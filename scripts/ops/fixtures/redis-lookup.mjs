// Child process only. Simulate a failed lookup before opening any socket.
import dns from 'node:dns';
import { RedisCache } from '../../../packages/infrastructure/dist/cache/index.js';
import { BullMQQueue } from '../../../packages/infrastructure/dist/queue/index.js';

dns.lookup = (host, _options, callback) =>
  queueMicrotask(() =>
    callback(
      Object.assign(new Error('lookup rejected ' + host), { hostname: host, code: 'ENOTFOUND' })
    )
  );
const connection = { host: process.argv[2] };
const cache = new RedisCache(connection);
const queue = new BullMQQueue({ name: 'fixture', connection });
queue.process('fixture', async () => {});
await cache.connect().catch(() => {});
// Stop the client's automatic reconnect loop after collecting the first errors.
setTimeout(() => process.exit(0), 500);
