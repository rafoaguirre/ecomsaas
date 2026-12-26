import { WORKER_JOBS } from '@ecomsaas/application/ports';
import Redis from 'ioredis';
import type { RedisConnectionConfig } from '../cache/redis-config';

// BullMQ 6, standalone Redis 7. EVAL_RO enforces read-only access and gives
// each queue one consistent snapshot. Constructing a Queue can write metadata.
// Bound per-job reads even if a producer floods a queue. Never fetch job data,
// stack traces or failure reasons. Only aggregate integers leave Redis.
const snapshot = `
local prefix = KEYS[1]
if redis.call('EXISTS', prefix .. 'meta') == 0 then return nil end
local clock = redis.call('TIME')
local now = tonumber(clock[1]) * 1000 + math.floor(tonumber(clock[2]) / 1000)
local hour = now - 3600000
local limit = 100
local counts = {
  paused = redis.call('HEXISTS', prefix .. 'meta', 'paused'),
  waiting = 0, active = 0, delayed = 0, retries = 0, overdue = 0,
  failed_retained = redis.call('ZCARD', prefix .. 'failed'),
  failed_hour = redis.call('ZCOUNT', prefix .. 'failed', hour, '+inf'),
  reconciliation_failed_hour = 0, truncated = 0
}
for _, state in ipairs({'wait','paused','prioritized','waiting-children','active','delayed'}) do
  local key = prefix .. state
  local list = state == 'wait' or state == 'paused' or state == 'active'
  local size = redis.call(list and 'LLEN' or 'ZCARD', key)
  local group = (state == 'active' or state == 'delayed') and state or 'waiting'
  counts[group] = counts[group] + size
  if size > limit then counts.truncated = 1 end
  for _, id in ipairs(redis.call(list and 'LRANGE' or 'ZRANGE', key, 0, limit-1)) do
    local job = prefix .. id
    local made = redis.call('HGET', job, 'atm')
    if made and tonumber(made) > 0 then counts.retries = counts.retries + 1 end
    -- A delayed score can outlive its job. Verify the record before using the due time.
    local since = tonumber(redis.call('HGET', job, state == 'active' and 'processedOn' or 'timestamp'))
    if not since or since < 0 or since % 1 ~= 0 then return nil end
    if state == 'delayed' then
      since = math.floor(tonumber(redis.call('ZSCORE', key, id)) / 4096)
    end
    if since <= now - 300000 then counts.overdue = counts.overdue + 1 end
  end
end
if counts.failed_hour > limit then counts.truncated = 1 end
for _, id in ipairs(redis.call('ZREVRANGEBYSCORE', prefix .. 'failed', '+inf', hour, 'LIMIT', 0, limit)) do
  local name = redis.call('HGET', prefix .. id, 'name')
  if not name then return nil end
  if name == ARGV[1] then counts.reconciliation_failed_hour = counts.reconciliation_failed_hour + 1 end
end
return cjson.encode(counts)
`;

export async function readQueueHealth(
  redis: RedisConnectionConfig,
  name: string
): Promise<unknown> {
  if (!/^[a-zA-Z0-9_.-]{1,128}$/.test(name)) throw new Error('Invalid queue');
  const client = new Redis({
    host: redis.host,
    port: redis.port,
    username: redis.username,
    password: redis.password,
    ...(redis.tls ? { tls: redis.ca ? { ca: redis.ca } : {} } : {}),
    lazyConnect: true,
    enableReadyCheck: false,
    enableOfflineQueue: false,
    disableClientInfo: true,
    connectTimeout: 3000,
    commandTimeout: 3000,
    maxRetriesPerRequest: 0,
    retryStrategy: () => null,
  });
  // The caller reports an unavailable source. Redis errors may include command arguments.
  client.on('error', () => {});
  try {
    await client.connect();
    if (redis.db) await client.select(redis.db);
    const result = await client.call(
      'EVAL_RO',
      snapshot,
      1,
      'bull:' + name + ':',
      WORKER_JOBS.PAYMENT_RECONCILIATION
    );
    if (typeof result !== 'string') throw new Error('Queue data unavailable');
    return JSON.parse(result);
  } finally {
    client.disconnect();
  }
}
