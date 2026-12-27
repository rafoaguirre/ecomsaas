import { Socket } from 'node:net';

// Install the guard before loading any service code. Even an application retry
// that swallows a blocked connection must invalidate the run.
export async function runIsolated(work) {
  const { connect } = Socket.prototype;
  const { fetch } = globalThis;
  const { log } = console;
  let attemptedNetwork = false;
  const rejectNetwork = () => {
    attemptedNetwork = true;
    throw new Error('Network disabled in local benchmark');
  };
  Socket.prototype.connect = rejectNetwork;
  globalThis.fetch = rejectNetwork;
  // Keep synthetic traces out of the aggregate report.
  console.log = () => {};
  try {
    const result = await work();
    if (attemptedNetwork) throw new Error('Network attempted');
    return result;
  } finally {
    Socket.prototype.connect = connect;
    globalThis.fetch = fetch;
    console.log = log;
  }
}

async function main() {
  if (process.argv.length !== 2 || process.env.CI) {
    console.error('Local benchmark only. Run outside CI without arguments.');
    process.exitCode = 1;
    return;
  }
  try {
    const result = await runIsolated(async () => {
      const { benchmark } = await import('./commerce.mjs');
      return benchmark();
    });
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    if (!result.passed) process.exitCode = 1;
  } catch (error) {
    console.error(
      error?.code === 'MODULE_NOT_FOUND'
        ? 'Build the API and dependencies before running the local benchmark.'
        : 'Local benchmark aborted. Check isolation, setup, warm-up and fixture assertions.'
    );
    process.exitCode = 1;
  }
}

if (import.meta.main) await main();
