import { Global, Module, Logger, Inject, Optional, type OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { RedisCache, parseRedisUrl, parseRedisPort } from '@ecomsaas/infrastructure/cache';
import { BullMQQueue } from '@ecomsaas/infrastructure/queue';
import type { Cache, RedisConnectionConfig } from '@ecomsaas/infrastructure/cache';
import type { Queue } from '@ecomsaas/infrastructure/queue';
import { InMemoryCache } from '@ecomsaas/infrastructure/cache';
import { InMemoryQueue } from '@ecomsaas/infrastructure/queue';

export const CACHE = Symbol('CACHE');
export const JOB_QUEUE = Symbol('JOB_QUEUE');
export const AUTOMATION_QUEUE = Symbol('AUTOMATION_QUEUE');
export const REDIS_CACHE_INSTANCE = Symbol('REDIS_CACHE_INSTANCE');

interface RedisConfig extends RedisConnectionConfig {
  /** Original URL (if provided). Used by ioredis constructor in RedisCache. */
  url?: string;
}

/** Parse Redis config from environment. Returns null when unconfigured. */
function resolveRedisConfig(config: ConfigService): RedisConfig | null {
  const url = config.get<string>('REDIS_URL');
  const host = config.get<string>('REDIS_HOST');
  const password = config.get<string>('REDIS_PASSWORD')?.trim();
  const redisTls = config.get<string>('REDIS_TLS');
  const redisCa = parseBase64Certificate(config.get<string>('REDIS_CA_CERT_BASE64'));

  if (!url && !host) return null;

  if (url) {
    try {
      const parsed = parseRedisUrl(url);
      return { ...parsed, tls: parseBoolean(redisTls, parsed.tls ?? false), ca: redisCa };
    } catch (error) {
      logger.error((error as Error).message);
      return null;
    }
  }

  const portRaw = config.get<string>('REDIS_PORT') ?? '6379';
  try {
    const port = parseRedisPort(portRaw);
    return {
      host: host!,
      port,
      password: password || undefined,
      tls: parseBoolean(redisTls, false),
      ca: redisCa,
    };
  } catch (error) {
    logger.error((error as Error).message);
    return null;
  }
}

const logger = new Logger('RedisModule');

@Global()
@Module({
  providers: [
    {
      provide: AUTOMATION_QUEUE,
      inject: [ConfigService],
      useFactory: (config: ConfigService): Queue | null => {
        if (config.get<string>('AUTOMATION_QUEUE_ENABLED') !== 'true') return null;
        const rc = resolveRedisConfig(config);
        if (!rc) throw new Error('Queued automation requires Redis');
        return new BullMQQueue({
          name: 'ecomsaas-automation',
          connection: {
            host: rc.host,
            port: rc.port,
            password: rc.password,
            db: rc.db,
            username: rc.username,
            ...(rc.tls ? { tls: rc.ca ? { ca: rc.ca } : {} } : {}),
          },
        });
      },
    },
    {
      provide: REDIS_CACHE_INSTANCE,
      useFactory: async (config: ConfigService): Promise<RedisCache | null> => {
        const rc = resolveRedisConfig(config);
        if (!rc) {
          logger.warn('Redis disabled — no REDIS_URL or REDIS_HOST configured');
          return null;
        }

        try {
          const cache = new RedisCache({
            url: rc.url,
            host: rc.host,
            port: rc.port,
            username: rc.username,
            password: rc.password,
            db: rc.db ?? 0,
            tls: rc.tls,
            ca: rc.ca,
            prefix: 'cache',
          });
          await cache.connect();
          logger.log('Redis cache connected');
          return cache;
        } catch (error) {
          logger.error(
            'Redis cache connection failed — falling back to in-memory',
            (error as Error).stack ?? String(error)
          );
          return null;
        }
      },
      inject: [ConfigService],
    },
    {
      provide: CACHE,
      useFactory: (redisCache: RedisCache | null): Cache => {
        return redisCache ?? new InMemoryCache();
      },
      inject: [REDIS_CACHE_INSTANCE],
    },
    {
      provide: JOB_QUEUE,
      useFactory: (config: ConfigService): Queue => {
        const rc = resolveRedisConfig(config);
        if (!rc) {
          logger.warn('In-memory queue active — not suitable for production');
          return new InMemoryQueue();
        }

        logger.log('BullMQ queue initialized');
        return new BullMQQueue({
          name: 'ecomsaas',
          connection: {
            host: rc.host,
            port: rc.port,
            password: rc.password,
            db: rc.db,
            username: rc.username,
            ...(rc.tls ? { tls: rc.ca ? { ca: rc.ca } : {} } : {}),
          },
        });
      },
      inject: [ConfigService],
    },
  ],
  exports: [CACHE, JOB_QUEUE, REDIS_CACHE_INSTANCE, AUTOMATION_QUEUE],
})
export class RedisModule implements OnModuleDestroy {
  constructor(
    @Inject(CACHE) private readonly cache: Cache,
    @Inject(JOB_QUEUE) private readonly queue: Queue,
    @Optional() @Inject(AUTOMATION_QUEUE) private readonly automationQueue: Queue | null = null
  ) {}

  async onModuleDestroy(): Promise<void> {
    logger.log('Shutting down Redis connections…');
    if (this.cache.destroy) await this.cache.destroy();
    await this.queue.close();
    await this.automationQueue?.close();
  }
}

function parseBoolean(raw: string | undefined, fallback: boolean): boolean {
  if (raw === undefined || raw === '') return fallback;
  const normalized = raw.trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(normalized)) return true;
  if (['0', 'false', 'no', 'off'].includes(normalized)) return false;
  return fallback;
}

function parseBase64Certificate(raw: string | undefined): string | undefined {
  const trimmed = raw?.trim();
  if (!trimmed) return undefined;
  return Buffer.from(trimmed, 'base64').toString('utf8');
}
