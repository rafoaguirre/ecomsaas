import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { Socket } from 'node:net';
import { test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { localClient } from './database.mjs';
import { countCall, measure, summarize } from './measure.mjs';
import { runIsolated } from './run.mjs';

test('nearest ranks, throughput and inclusive ceilings use all observations', () => {
  const samples = Array.from({ length: 100 }, (_, i) => ({
    ms: 100 - i,
    database: 2,
    provider: 1,
    failed: false,
  }));
  const budget = { p95Ms: 95, database: 2, provider: 1 };
  const report = summarize(samples, 2000, budget);
  assert.deepEqual([report.p50Ms, report.p95Ms, report.p99Ms], [50, 95, 99]);
  assert.equal(report.operationsPerSecond, 50);
  assert.deepEqual(report.breaches, []);
  samples[5].failed = true;
  samples[5].ms += 0.01;
  samples[5].database++;
  samples[5].provider++;
  const failed = summarize(samples, 2000, budget);
  assert.equal(failed.errorRate, 0.01);
  assert.deepEqual(failed.breaches, ['errors', 'p95Ms', 'database', 'provider']);
});

const plan = { warmup: 2, iterations: 4, concurrency: 2 };
const budget = { p95Ms: 1000, database: 1, provider: 1 };

test('exclude warm-ups, isolate overlapping call counts and detect a single overrun', async () => {
  let active = 0;
  let peak = 0;
  const report = await measure(
    {
      budget,
      async invoke(index) {
        peak = Math.max(peak, ++active);
        countCall('database');
        await setImmediate();
        if (index < 2) countCall('provider');
        if (index === 2) countCall('database');
        --active;
        return index;
      },
      verify: assert.equal,
    },
    plan
  );
  assert.equal(peak, 2);
  assert.equal(report.attempts, 4);
  assert.deepEqual(report.database, { total: 5, maxPerOperation: 2 });
  assert.deepEqual(report.provider, { total: 0, maxPerOperation: 0 });
  assert.deepEqual(report.breaches, ['database']);
});

test('count thrown errors and incorrect results without including their contents', async () => {
  const scenario = {
    budget,
    async invoke(index) {
      if (index === 2) throw new Error('synthetic failure');
      return index === 3 ? 'incorrect' : index;
    },
    verify: assert.equal,
  };
  const report = await measure(scenario, plan);
  assert.equal(report.errors, 2);
  assert.equal(report.errorRate, 0.5);
  assert.deepEqual(report.breaches, ['errors']);
  assert.doesNotMatch(JSON.stringify(report), /synthetic failure|incorrect/);
  await assert.rejects(measure(scenario, { ...plan, warmup: 3 }), /warmup failed/);
});

test('the local adapter rejects unrecognized query shapes and procedures before execution', async () => {
  const client = localClient(null);
  await assert.rejects(client.from('orders').select('id').returns(), assert.AssertionError);
  await assert.rejects(client.rpc('unsupported', {}), assert.AssertionError);
  await assert.rejects(
    client.rpc('attach_checkout_intent', { unknown: true }),
    assert.AssertionError
  );
});

test('the entry point refuses CI or any arguments before loading the application', () => {
  const main = fileURLToPath(new URL('./run.mjs', import.meta.url));
  for (const [env, args] of [
    [{ CI: 'true' }, []],
    [{}, ['--target', 'unused']],
  ]) {
    const result = spawnSync(process.execPath, [main, ...args], { env, encoding: 'utf8' });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Local benchmark only/);
    assert.equal(result.stdout, '');
  }
});

test('fetch and socket guards invalidate even a swallowed network attempt', async () => {
  const { connect } = Socket.prototype;
  const { fetch } = globalThis;
  await assert.rejects(
    runIsolated(async () => {
      assert.throws(() => globalThis.fetch(), /Network disabled/);
      assert.throws(() => new Socket().connect(), /Network disabled/);
    }),
    /Network attempted/
  );
  assert.equal(Socket.prototype.connect, connect);
  assert.equal(globalThis.fetch, fetch);
});
