// Run via smoke-image.sh inside the disposable API container and its internal Docker network.
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { EmailJobHandlers, EMAIL_JOBS, ResendEmailSender } from '@ecomsaas/infrastructure/email';
import { BullMQQueue } from '@ecomsaas/infrastructure/queue';

const { REDIS_HOST: host, REDIS_PASSWORD: password, BULL_BOARD_PASSWORD: board } = process.env;
assert.match(host, /^ecomsaas-smoke-api-\d+-\d+-redis$/);
assert.ok(board && password);

const dashboard = 'http://127.0.0.1:3000/admin/queues';
const headers = { Authorization: 'Basic ' + Buffer.from('admin:' + board).toString('base64') };
for (const path of ['/', '/api/queues', '/api/redis/stats']) {
  const anonymous = await fetch(dashboard + path, { redirect: 'manual' });
  assert.equal(anonymous.status, 401);
  const response = await fetch(dashboard + path, { headers, redirect: 'manual' });
  assert.equal(response.status, 200, 'Authenticated dashboard ' + path);
  if (path === '/api/queues') assert.ok((await response.json()).queues.length > 0);
  if (path === '/api/redis/stats') assert.ok((await response.json()).version);
}

const queue = new BullMQQueue({ name: 'smoke-upgrade', connection: { host, password } });
const raw = queue.getBullQueue();
const originalFetch = globalThis.fetch;
try {
  // Exercise the bundled parser via the supported scheduler API. App schedules still use Croner.
  const pattern = '15 4 1 * *';
  await raw.upsertJobScheduler('sample', { pattern, tz: 'UTC', startDate: Date.now() + 86400000 });
  assert.equal((await raw.getJobScheduler('sample')).pattern, pattern);
  assert.ok(await raw.removeJobScheduler('sample'));

  // Start with queued work, then attach the consumer. Retrying must preserve identity and payload.
  const job = { deduplicationId: 'same-job', attempts: 2 };
  await queue.add('delivery', { value: 1 }, job);
  await queue.add('delivery', { value: 2 }, job);
  assert.equal(await queue.size(), 1);
  const seen = [];
  queue.process('delivery', async ({ id, attempts, data }) => {
    seen.push([id, attempts, data.value]);
    if (!attempts) throw new Error('Fixture failure before retry');
  });
  for (let i = 0; i < 150 && !(await raw.getCompletedCount()); i++) await sleep(100);
  assert.deepEqual(seen, [
    ['same-job', 0, 1],
    ['same-job', 1, 1],
  ]);
  assert.equal(await raw.getCompletedCount(), 1);
  assert.equal(await raw.getFailedCount(), 0);
  assert.equal(await queue.size(), 0);
  // Exercise the bundled provider adapter through a real worker, using only synthetic replies.
  const sender = new ResendEmailSender({
    apiKey: 'fixture',
    defaultFrom: { email: 'sender@example.test' },
    baseUrl: 'https://provider.invalid',
  });
  let failure;
  let deliveries = 0;
  new EmailJobHandlers(
    sender,
    queue,
    {
      async claim() {
        return { status: 'claimed', leaseToken: 'fixture' };
      },
      async markDelivered() {
        deliveries++;
      },
      async markFailed(input) {
        failure = input;
      },
    },
    { log() {} }
  ).register();
  for (const [label, status, body, reason] of [
    ['forbidden', 403, 'private detail', 'Email provider HTTP 403'],
    ['malformed', 200, '{"id":', 'Delivery receipt uncertain'],
    ['missing', 200, '{}', 'Delivery receipt uncertain'],
  ]) {
    failure = undefined;
    const keys = [];
    globalThis.fetch = async (_url, options) => {
      keys.push(options.headers['Idempotency-Key']);
      return new Response(body, { status });
    };
    const id = await queue.add(EMAIL_JOBS.ORDER_STATUS_UPDATE, {
      customerEmail: 'buyer@example.test',
      customerName: 'Test',
      orderRef: 'fixture',
      previousStatus: 'NEW',
      newStatus: 'PLACED',
      idempotencyKey: 'fixture-' + label,
    });
    const job = await raw.getJob(id);
    for (let i = 0; i < 150 && (await job.getState()) !== 'failed'; i++) await sleep(100);
    const rejected = await raw.getJob(id);
    assert.equal(await rejected.getState(), 'failed');
    assert.equal(rejected.attemptsMade, 1);
    assert.equal(rejected.failedReason, 'Job held for review');
    assert.equal(rejected.opts.removeOnFail.count, 500);
    assert.equal(deliveries, 0);
    assert.equal(keys.length, 1);
    assert.match(keys[0], /^ecomsaas\/[a-f0-9]{64}$/);
    assert.equal(failure.suspendRetries, true);
    assert.equal(failure.errorMessage, reason);
  }
  console.log('Protected dashboard, scheduling, deduplication, retry and email holds passed');
} finally {
  globalThis.fetch = originalFetch;
  await queue.close();
}
