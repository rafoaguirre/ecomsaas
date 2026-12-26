import { readQueueHealth } from '@ecomsaas/infrastructure/queue';
import { resolveConfig } from '../config.js';
import { readDatabase } from './database.js';
import { prometheus, report } from './report.js';

// This is a separate, single-use entry point. Never load dotenv files, start a
// consumer or register schedules when an operator inspects the worker.
function queue(source: 'email' | 'automation') {
  const { redis, queueName, emailQueueName } = resolveConfig();
  if (!emailQueueName || queueName === emailQueueName) throw new Error('Ambiguous queues');
  return readQueueHealth(redis, source === 'email' ? emailQueueName : queueName);
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length && (args.length !== 1 || args[0] !== '--prometheus')) {
    console.error('Usage: node dist/operations.js [--prometheus]');
    return 2;
  }
  // Low-level diagnostics can include Redis command arguments or HTTP headers.
  // Decline to open connections when they could escape the report boundary.
  if (
    process.env.DEBUG ||
    process.env.NODE_DEBUG ||
    process.env.NODE_DEBUG_NATIVE ||
    process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0'
  ) {
    console.error('Operations check requires normal logging and TLS verification');
    return 2;
  }
  const result = await report({
    database: readDatabase,
    email: () => queue('email'),
    automation: () => queue('automation'),
  });
  console.log(args.length ? prometheus(result) : JSON.stringify(result));
  return result.status === 'unknown' ? 2 : result.status === 'attention' ? 1 : 0;
}

// Bound even DNS/TLS or driver shutdown failures without exposing exceptions.
setTimeout(() => process.exit(2), 10000).unref();
main().then(
  (code) => {
    process.exitCode = code;
  },
  () => {
    console.error('Operations check unavailable');
    process.exitCode = 2;
  }
);
