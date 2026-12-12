import { parseRedisUrl, parseRedisPort } from '@ecomsaas/infrastructure/cache';
import type { RedisConnectionConfig } from '@ecomsaas/infrastructure/cache';

export type WorkerMode = 'consumer' | 'scheduler' | 'all';

/**
 * Worker configuration resolved from environment variables.
 */
export interface WorkerConfig {
  redis: RedisConnectionConfig;
  /** BullMQ queue name (must match the API producer). */
  queueName: string;
  emailQueueName?: string;
  /** Node environment. */
  nodeEnv: string;
  /** Log level override. */
  logLevel: string;
  /** Optional Supabase admin configuration for scheduled jobs. */
  supabase: {
    url: string;
    serviceRoleKey: string;
  } | null;
  /** Optional Stripe configuration for payment reconciliation. */
  stripe: {
    secretKey: string;
  } | null;
  /** Email delivery settings for worker notifications. */
  email: {
    apiKey?: string;
    fromEmail: string;
    fromName: string;
  };
  /** Runtime composition mode for the worker package. */
  runtimeMode: WorkerMode;
  /** Dedicated consumer runtime; enabled by default. */
  consumer: {
    enabled: boolean;
  };
  /** In-process cron scheduler. Off by default unless explicitly enabled. */
  scheduler: {
    enabled: boolean;
  };
}

/**
 * Optional runtime keys that may be resolved from the configured secrets provider
 * before the worker reads process.env.
 */
export const OPTIONAL_PRELOAD_KEYS = [
  'REDIS_URL',
  'REDIS_HOST',
  'REDIS_PORT',
  'REDIS_PASSWORD',
  'REDIS_TLS',
  'REDIS_CA_CERT_BASE64',
  'QUEUE_NAME',
  'EMAIL_QUEUE_NAME',
  'NODE_ENV',
  'LOG_LEVEL',
  'SUPABASE_URL',
  'SUPABASE_SERVICE_ROLE_KEY',
  'STRIPE_SECRET_KEY',
  'RESEND_API_KEY',
  'EMAIL_FROM',
  'EMAIL_FROM_NAME',
  'WORKER_MODE',
  'SCHEDULER_ENABLED',
] as const;

/**
 * Resolve worker configuration from process.env.
 * Throws on missing required values.
 */
export function resolveConfig(): WorkerConfig {
  const redisUrl = process.env['REDIS_URL'];
  const redisHost = process.env['REDIS_HOST'];
  const redisPassword = process.env['REDIS_PASSWORD']?.trim();
  const redisTls = process.env['REDIS_TLS'];
  const redisCa = parseBase64Certificate(process.env['REDIS_CA_CERT_BASE64']);
  const supabaseUrl = process.env['SUPABASE_URL'];
  const supabaseServiceRoleKey = process.env['SUPABASE_SERVICE_ROLE_KEY'];
  const stripeSecretKey = process.env['STRIPE_SECRET_KEY'];

  let redis: RedisConnectionConfig;

  if (redisUrl) {
    const parsed = parseRedisUrl(redisUrl);
    redis = { ...parsed, tls: parseBoolean(redisTls, parsed.tls ?? false), ca: redisCa };
  } else if (redisHost) {
    const portRaw = process.env['REDIS_PORT'] ?? '6379';
    redis = {
      host: redisHost,
      port: parseRedisPort(portRaw),
      password: redisPassword || undefined,
      tls: parseBoolean(redisTls, false),
      ca: redisCa,
    };
  } else {
    throw new Error('Worker requires Redis — set REDIS_URL or REDIS_HOST');
  }

  const supabase =
    supabaseUrl && supabaseServiceRoleKey
      ? { url: supabaseUrl, serviceRoleKey: supabaseServiceRoleKey }
      : null;

  const stripe = stripeSecretKey ? { secretKey: stripeSecretKey } : null;
  const runtimeMode = parseWorkerMode(
    process.env['WORKER_MODE'],
    parseBoolean(process.env['SCHEDULER_ENABLED'], false) ? 'all' : 'consumer'
  );

  return {
    redis,
    queueName: process.env['QUEUE_NAME'] ?? 'ecomsaas-automation',
    emailQueueName: process.env['EMAIL_QUEUE_NAME'] ?? 'ecomsaas',
    nodeEnv: process.env['NODE_ENV'] ?? 'development',
    logLevel: process.env['LOG_LEVEL'] ?? 'info',
    supabase,
    stripe,
    email: {
      apiKey: process.env['RESEND_API_KEY'],
      fromEmail: process.env['EMAIL_FROM'] ?? 'noreply@ecomsaas.dev',
      fromName: process.env['EMAIL_FROM_NAME'] ?? 'EcomSaaS',
    },
    runtimeMode,
    consumer: {
      enabled: runtimeMode !== 'scheduler',
    },
    scheduler: {
      enabled: runtimeMode !== 'consumer',
    },
  };
}

function parseBoolean(raw: string | undefined, fallback: boolean): boolean {
  if (raw === undefined || raw === '') return fallback;
  const v = raw.toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(v)) return true;
  if (['0', 'false', 'no', 'off'].includes(v)) return false;
  return fallback;
}

function parseBase64Certificate(raw: string | undefined): string | undefined {
  const trimmed = raw?.trim();
  if (!trimmed) return undefined;
  return Buffer.from(trimmed, 'base64').toString('utf8');
}

function parseWorkerMode(raw: string | undefined, fallback: WorkerMode): WorkerMode {
  if (!raw) {
    return fallback;
  }

  switch (raw) {
    case 'consumer':
    case 'scheduler':
    case 'all':
      return raw;
    default:
      return fallback;
  }
}
