import { AsyncLocalStorage } from 'node:async_hooks';
import { performance } from 'node:perf_hooks';

const calls = new AsyncLocalStorage();

export function countCall(kind) {
  calls.getStore()[kind]++;
}

// Nearest rank, including failures. A fast failure must never make a run pass.
export function summarize(samples, elapsedMs, budget) {
  const sorted = samples.map((s) => s.ms).sort((a, b) => a - b);
  const percentile = (p) => sorted[Math.ceil(p * sorted.length) - 1];
  const errors = samples.filter((s) => s.failed).length;
  const counts = (key) => ({
    total: samples.reduce((sum, sample) => sum + sample[key], 0),
    maxPerOperation: Math.max(...samples.map((sample) => sample[key])),
  });
  const database = counts('database');
  const provider = counts('provider');
  const breaches = [];
  if (errors) breaches.push('errors');
  if (percentile(0.95) > budget.p95Ms) breaches.push('p95Ms');
  if (database.maxPerOperation > budget.database) breaches.push('database');
  if (provider.maxPerOperation > budget.provider) breaches.push('provider');

  return {
    attempts: samples.length,
    errors,
    errorRate: errors / samples.length,
    operationsPerSecond: Number(((1000 * samples.length) / elapsedMs).toFixed(2)),
    p50Ms: percentile(0.5),
    p95Ms: percentile(0.95),
    p99Ms: percentile(0.99),
    database,
    provider,
    budget,
    breaches,
  };
}

// Each lane starts its next request only when the previous one has returned.
// Wait for all warm-ups before starting the wall clock for throughput.
export async function measure(scenario, { concurrency, warmup, iterations }) {
  const { invoke, verify, budget } = scenario;
  async function batch(start, size) {
    let next = start;
    const samples = [];
    async function lane() {
      while (next < start + size) {
        const index = next++;
        const sample = { database: 0, provider: 0, failed: false };
        const before = performance.now();
        try {
          const response = await calls.run(sample, invoke, index);
          sample.ms = performance.now() - before;
          await verify(response, index);
        } catch {
          sample.ms ??= performance.now() - before;
          sample.failed = true;
        }
        samples.push(sample);
      }
    }
    await Promise.all(Array.from({ length: concurrency }, lane));
    return samples;
  }

  const warm = await batch(0, warmup);
  if (warm.some((sample) => sample.failed)) throw new Error('warmup failed');
  const before = performance.now();
  const samples = await batch(warmup, iterations);
  return summarize(samples, performance.now() - before, budget);
}
