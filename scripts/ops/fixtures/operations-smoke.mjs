// Run only inside the disposable worker smoke network. No deployed queue names,
// credentials or service endpoints are inherited by the operator command.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { Queue, Worker } from 'bullmq';

assert.match(process.env.REDIS_HOST, /^ecomsaas-smoke-worker-\d+-\d+-redis$/);
assert.ok(process.env.REDIS_PASSWORD === 'smoke-fixture');
const connection = { host: process.env.REDIS_HOST, password: process.env.REDIS_PASSWORD };
const marker = randomUUID();
const email = new Queue('email-' + marker, { connection });
const automation = new Queue('automation-' + marker, { connection });
const db = createServer((req, res) => {
  assert.equal(req.url, '/rest/v1/rpc/operator_health_v1');
  res.setHeader('Content-Type', 'application/json');
  res.end(
    JSON.stringify({
      setup_unresolved: 0,
      payment_review: 0,
      payment_failed: 0,
      payment_stale: 0,
      cancellation_claims: 0,
      paid_without_receipt: 0,
      delivery_active: 0,
      delivery_expired: 0,
      delivery_failed: 0,
      delivery_suspended: 0,
      delivery_exhausted: 0,
      outbox_pending: 0,
      outbox_parked: 0,
      outbox_sequenced: 0,
      dispatch_exhausted: 0,
      dispatch_overdue: 0,
    })
  );
});
db.listen(0, '127.0.0.1');
await once(db, 'listening');
async function check(exit, args = [], queue = email.name) {
  const cmd = spawn(process.execPath, ['dist/operations.js', ...args], {
    env: {
      REDIS_HOST: connection.host,
      REDIS_PASSWORD: connection.password,
      QUEUE_NAME: automation.name,
      EMAIL_QUEUE_NAME: queue,
      SUPABASE_URL: 'http://127.0.0.1:' + db.address().port,
      SUPABASE_SERVICE_ROLE_KEY: marker,
    },
    timeout: 15000,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  for (const stream of [cmd.stdout, cmd.stderr])
    stream.on('data', (chunk) => {
      output += chunk;
    });
  const [code] = await once(cmd, 'close');
  assert.ok(
    ![marker, connection.host, connection.password, '127.0.0.1', 'Worker ready'].some((value) =>
      output.includes(value)
    )
  );
  assert.equal(code, exit);
  return args.length ? output : JSON.parse(output);
}
const worker = new Worker(
  automation.name,
  async () => {
    throw new Error(marker);
  },
  { connection }
);
try {
  await Promise.all([worker.waitUntilReady(), email.waitUntilReady(), automation.waitUntilReady()]);
  const redis = await email.getBackend().client;
  const missing = 'uninitialized-' + marker;
  assert.deepEqual((await check(2, [], missing)).missing, ['email']);
  assert.equal(await redis.exists('bull:' + missing + ':meta'), 0);
  // Retained history alone does not indicate a new incident.
  await redis.zadd(email.toKey('failed'), Date.now() - 7200000, 'historical');
  const ok = await check(0);
  assert.equal(ok.status, 'ok');
  assert.equal(ok.counts.email.failed_retained, 1);
  // A future score alone can outlive the job record. Damage only this disposable queue.
  const scheduled = new Queue('scheduled-' + marker, { connection });
  try {
    const job = await scheduled.add(
      'email.order-confirmation',
      { marker },
      { timestamp: Date.now() - 360000, delay: 3600000 }
    );
    const checkUnavailable = (args = []) => check(2, args, scheduled.name);
    const intact = await check(0, [], scheduled.name);
    assert.equal(intact.counts.email.delayed, 1);
    assert.equal(intact.counts.email.overdue, 0);
    const key = scheduled.toKey(job.id);
    const delayed = scheduled.toKey('delayed');
    const score = await redis.zscore(delayed, job.id);
    assert.ok(score);
    await redis.hset(key, 'timestamp', 'invalid');
    assert.deepEqual((await checkUnavailable()).missing, ['email']);
    assert.equal(await redis.del(key), 1);
    const incomplete = await checkUnavailable();
    assert.equal(incomplete.status, 'unknown');
    assert.deepEqual(incomplete.missing, ['email']);
    assert.equal(incomplete.counts.email, null);
    assert.deepEqual(incomplete.counts.database, intact.counts.database);
    assert.deepEqual(incomplete.counts.automation, intact.counts.automation);
    const metrics = await checkUnavailable(['--prometheus']);
    assert.match(metrics, /^ecomsaas_operations_available\{source="email"\} 0$/m);
    assert.doesNotMatch(metrics, /ecomsaas_operations_delayed\{source="email"\}/);
    assert.equal(await redis.exists(key), 0);
    assert.equal(await redis.zscore(delayed, job.id), score);
  } finally {
    await scheduled.close();
  }
  const failure = await automation.add('cron.payment-reconciliation', { marker });
  const retry = await automation.add('retry', { marker }, { attempts: 2, backoff: 120000 });
  for (let i = 0; i < 80; i++) {
    if ((await failure.isFailed()) && (await retry.isDelayed())) break;
    assert.ok(i < 79);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  await worker.close();
  await email.pause();
  const held = await email.add(
    'email.order-status-update',
    { marker },
    { timestamp: Date.now() - 360000 }
  );
  const snapshot = async () =>
    Promise.all([
      email.getJobCounts(),
      automation.getJobCounts(),
      redis.hgetall(email.toKey(held.id)),
      redis.hgetall(automation.toKey(failure.id)),
      redis.hgetall(automation.toKey(retry.id)),
    ]);
  const before = await snapshot();
  const { counts, status } = await check(1);
  assert.equal(status, 'attention');
  assert.equal(counts.email.paused, 1);
  assert.equal(counts.email.waiting, 1);
  assert.equal(counts.email.overdue, 1);
  assert.equal(counts.automation.failed_hour, 1);
  assert.equal(counts.automation.reconciliation_failed_hour, 1);
  assert.equal(counts.automation.delayed, 1);
  assert.equal(counts.automation.retries, 1);
  assert.equal(counts.automation.overdue, 0);
  assert.match(
    await check(1, ['--prometheus']),
    /ecomsaas_operations_retries\{source="automation"\} 1/
  );
  assert.deepEqual(await snapshot(), before);
  await email.addBulk(Array.from({ length: 100 }, () => ({ name: 'fixture', data: {} })));
  const large = await check(1);
  assert.equal(large.counts.email.waiting, 101);
  assert.equal(large.counts.email.truncated, 1);
  console.log(
    'Private operations check counted retries, paused work and reconciliation failures without modifying jobs'
  );
} finally {
  db.close();
  await worker.close();
  await Promise.all([email.close(), automation.close()]);
}
