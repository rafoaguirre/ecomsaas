import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { createServer as tcp } from 'node:net';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { install } from '../../../test/db/fixtures/install.mjs';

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
