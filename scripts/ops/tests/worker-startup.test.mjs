import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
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
