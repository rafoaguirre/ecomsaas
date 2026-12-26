import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { createServer as tcp } from 'node:net';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { install } from '../../../test/db/fixtures/install.mjs';
import { report, prometheus } from '../../../backends/worker/src/operations/report.ts';

const entry = fileURLToPath(
  new URL('../../../backends/worker/dist/operations.js', import.meta.url)
);

async function run(env, marker, args = []) {
  const child = spawn(process.execPath, [entry, ...args], {
    env,
    timeout: 14000,
    killSignal: 'SIGKILL',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '',
    stderr = '';
  child.stdout.on('data', (chunk) => {
    stdout += chunk;
  });
  child.stderr.on('data', (chunk) => {
    stderr += chunk;
  });
  const [code] = await once(child, 'close');
  assert.ok(
    ![marker, '127.0.0.1', 'WRONGPASS', 'at file:', 'Worker ready'].some((value) =>
      (stdout + stderr).includes(value)
    )
  );
  assert.equal(code, 2);
  return stdout;
}

test('the compiled check accepts real SQL counts and never forwards credentials on redirects or Redis errors', async (t) => {
  const db = new PGlite();
  t.after(() => db.close());
  await install(db);
  await db.exec(
    "insert into public.notification_deliveries(channel,idempotency_key,status) values('email.order-confirmation','fixture','failed'); set role service_role"
  );
  const marker = randomUUID();
  let mode = 'ok',
    forwarded = false,
    reads = 0;
  const server = createServer(async (req, res) => {
    if (req.url !== '/rest/v1/rpc/operator_health_v1') {
      forwarded = true;
      res.end(marker);
      return;
    }
    reads++;
    assert.ok(req.method === 'POST' && req.headers.apikey === marker);
    if (mode === 'redirect') return res.writeHead(307, { location: '/unexpected' }).end();
    if (mode === 'failure') return res.writeHead(500).end(marker);
    const { rows } = await db.query('select public.operator_health_v1() as counts');
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(rows[0].counts));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const redis = tcp((socket) => {
    socket.on('error', () => {});
    socket.once('data', () => {
      socket.end('-WRONGPASS ' + marker + '\r\n');
    });
  });
  redis.listen(0, '127.0.0.1');
  await once(redis, 'listening');
  t.after(() => redis.close());
  const env = {
    SUPABASE_URL: 'http://127.0.0.1:' + server.address().port,
    SUPABASE_SERVICE_ROLE_KEY: marker,
    REDIS_HOST: '127.0.0.1',
    REDIS_PORT: String(redis.address().port),
    REDIS_PASSWORD: marker,
  };
  const result = JSON.parse(await run(env, marker));
  assert.deepEqual(result.missing, ['email', 'automation']);
  assert.deepEqual(result.problems, ['database.delivery_failed']);
  assert.equal(result.counts.database.delivery_failed, 1);
  for (mode of ['redirect', 'failure']) {
    const unknown = JSON.parse(await run(env, marker));
    assert.equal(unknown.counts.database, null);
    assert.equal(unknown.status, 'unknown');
  }
  assert.equal(forwarded, false);
  assert.equal(reads, 3);
  assert.equal(await run(env, marker, [marker]), '');
  assert.equal(await run({ ...env, DEBUG: 'ioredis:*' }, marker), '');
  assert.equal(await run({ ...env, NODE_TLS_REJECT_UNAUTHORIZED: '0' }, marker), '');
  assert.equal(reads, 3);
});

test('the private collector accepts the worker format for all three statuses', async () => {
  function python(script, input) {
    const child = spawnSync(
      'python3',
      ['-B', '-c', 'import collect_operations as ops\n' + script],
      {
        cwd: fileURLToPath(new URL('../', import.meta.url)),
        encoding: 'utf8',
        timeout: 5000,
        input,
      }
    );
    assert.equal(child.status, 0, child.stderr);
    return child.stdout;
  }
  const counts = JSON.parse(
    python(
      'import json\nprint(json.dumps({s: dict.fromkeys(fields, 0) for s, fields in ops.SOURCES.items()}))'
    )
  );
  const readers = Object.fromEntries(
    Object.keys(counts).map((key) => [key, async () => counts[key]])
  );
  for (const [code, status] of ['ok', 'attention', 'unknown'].entries()) {
    if (code === 1) counts.database.payment_review = 1;
    if (code === 2) counts.email = null;
    const result = await report(readers);
    assert.equal(result.status, status);
    python(
      `import sys, time\nops.validate(sys.stdin.buffer.read(), ${code}, int(time.time()))`,
      prometheus(result) + '\n'
    );
  }
});

test('the alert threshold follows the worker email failure retention policy', () => {
  const worker = createRequire(new URL('../../../backends/worker/package.json', import.meta.url));
  const { EMAIL_FAILURE_RETENTION } = worker('@ecomsaas/infrastructure/queue');
  const rules = readFileSync(
    new URL('../../../infra/monitoring/operations.rules.yml', import.meta.url),
    'utf8'
  );
  const thresholds = [
    ...rules.matchAll(
      /^ +or ecomsaas_operations_failed_retained\{job="ecomsaas-operations",source="email"\} >= (\d+)$/gm
    ),
  ];
  assert.deepEqual(
    thresholds.map(([, value]) => Number(value)),
    [EMAIL_FAILURE_RETENTION]
  );
});
