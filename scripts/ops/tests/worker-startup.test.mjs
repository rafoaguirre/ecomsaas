import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { mkdtempSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const worker = fileURLToPath(new URL('../../../backends/worker/dist/main.js', import.meta.url));

test('the built worker reports the Stripe test safeguard without exposing startup errors', (t) => {
  // No inherited secrets or dotenv files. Both paths must exit before opening Redis.
  const cwd = mkdtempSync(join(tmpdir(), 'worker-startup-'));
  t.after(() => rmdirSync(cwd));
  function startup(requireTestKey) {
    const result = spawnSync(process.execPath, [worker], {
      cwd,
      timeout: 15000,
      encoding: 'utf8',
      env: {
        SECRETS_PROVIDER: 'env',
        REQUIRE_STRIPE_TEST_KEY: requireTestKey,
        STRIPE_SECRET_KEY: 'rejected-fixture',
        REDIS_URL: 'invalid-connection-fixture',
      },
    });
    assert.equal(result.status, 1);
    const output = result.stdout + result.stderr;
    assert.doesNotMatch(output, /rejected-fixture|invalid-connection-fixture|\bat .+\.js:\d+/);
    return output;
  }
  assert.match(startup('true'), /This stack requires a Stripe test key/);
  const other = startup('false');
  assert.match(other, /Worker failed to start/);
  assert.doesNotMatch(other, /This stack requires a Stripe test key/);
});

// A successful configuration parse is insufficient. Exercise the installed
// Redis clients and the production entry point, capturing both output streams.
async function redisFailure(t, mode, rejectAuth) {
  const cwd = mkdtempSync(join(tmpdir(), 'worker-redis-'));
  const password = randomBytes(32).toString('hex');
  const marker = randomUUID();
  let received = false;
  const sockets = new Set();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => {});
    socket.once('data', () => {
      received = true;
      if (rejectAuth) socket.write('-WRONGPASS ' + marker + '\r\n');
    });
  });
  t.after(() => {
    for (const socket of sockets) socket.destroy();
    server.close();
    rmdirSync(cwd);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const child = spawn(process.execPath, [worker], {
    cwd,
    timeout: 20000,
    killSignal: 'SIGKILL',
    env: {
      NODE_ENV: 'production',
      SECRETS_PROVIDER: 'env',
      WORKER_MODE: mode,
      REDIS_HOST: '127.0.0.1',
      REDIS_PORT: String(server.address().port),
      REDIS_PASSWORD: password,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding('utf8');
    stream.on('data', (chunk) => {
      output += chunk;
    });
  }
  const [code] = await once(child, 'close');
  assert.ok(received);
  // Never echo captured diagnostics in a failing assertion.
  assert.ok(!output.includes(password) && !output.includes(marker));
  assert.ok(!/WRONGPASS|127\.0\.0\.1|\bat .+\.js:/.test(output));
  assert.ok(
    !/Worker ready|In-process cron scheduler started|Job processors registered/.test(output)
  );
  assert.ok(output.includes('Worker failed to start'));
  assert.equal(code, 1);
  return output;
}

test('a rejected Redis login is redacted and cannot signal worker readiness', async (t) => {
  const output = await redisFailure(t, 'all', true);
  for (const role of ['producer', 'consumer']) {
    const reports = output.split('Redis ' + role + ' error').length - 1;
    assert.equal(reports, 1);
  }
});

test('a silent Redis connection bounds scheduler startup without registering schedules', async (t) => {
  const output = await redisFailure(t, 'scheduler', false);
  assert.ok(!output.includes('Cron registered'));
});

// Isolate lookup failure inside the test process. No resolver or live service is used.
test('compiled cache and queue hide lookup errors and hostnames', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'redis-lookup-'));
  t.after(() => rmdirSync(cwd));
  const host = randomUUID() + '.invalid';
  const fixture = fileURLToPath(new URL('../fixtures/redis-lookup.mjs', import.meta.url));
  const result = spawnSync(process.execPath, [fixture, host], {
    cwd,
    env: {},
    timeout: 15000,
    encoding: 'utf8',
  });
  assert.equal(result.status, 0);
  const output = result.stdout + result.stderr;
  assert.ok(!output.includes(host) && !/ENOTFOUND|lookup rejected|\bat .+\.js:/.test(output));
  for (const role of ['cache', 'producer', 'consumer']) {
    assert.ok(output.includes('Redis ' + role + ' error'));
  }
});
