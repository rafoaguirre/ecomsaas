import { BullMQQueue } from '@ecomsaas/infrastructure/queue';
import { createLogger } from '@ecomsaas/infrastructure/logger';
import { createSupabaseClient, requireBackendSchema } from '@ecomsaas/infrastructure/database';
import { SupabaseNotificationDeliveryStore } from '@ecomsaas/infrastructure/automation';
import { createEmailSender, EmailJobHandlers } from '@ecomsaas/infrastructure/email';
import {
  bootstrapEnvWithSecrets,
  loadLocalEnvFiles,
  enforceStripeTestMode,
  StripeTestKeyRequiredError,
} from '@ecomsaas/infrastructure/secrets';
import { OPTIONAL_PRELOAD_KEYS, resolveConfig } from './config.js';
import { createLowStockAlertJobRunner } from './low-stock/createLowStockAlertJobRunner.js';
import { createPaymentReconciliationJobRunner } from './payment-reconciliation/createPaymentReconciliationJobRunner.js';
import { createStaleOrderCleanupJobRunner } from './stale-orders/createStaleOrderCleanupJobRunner.js';
import { startScheduler } from './scheduler.js';
import {
  WORKER_JOBS,
  processPaymentReconciliation,
  processLowStockAlerts,
  processStaleOrderCleanup,
} from './processors.js';
import type {
  PaymentReconciliationData,
  LowStockAlertData,
  StaleOrderCleanupData,
} from './processors.js';
import type { WorkerDeps } from './deps.js';

async function main(): Promise<void> {
  // 1. Load local env files first so package-level development config is
  // available to both the secrets bootstrap and the config resolver.
  loadLocalEnvFiles();

  // 2. Resolve secrets-backed environment, then read config.
  await bootstrapEnvWithSecrets({
    optionalKeys: OPTIONAL_PRELOAD_KEYS,
  });
  enforceStripeTestMode(process.env);

  // 3. Resolve config (throws if Redis unconfigured)
  const config = resolveConfig();

  // 4. Create logger with resolved log level
  const logger = createLogger({ name: 'worker', level: config.logLevel });
  logger.info('Worker starting…');
  logger.info('Config resolved', {
    env: config.nodeEnv,
    mode: config.runtimeMode,
    paymentReconciliationEnabled: Boolean(config.supabase && config.stripe),
    lowStockAlertsEnabled: Boolean(config.supabase),
  });

  const supabase = config.supabase
    ? createSupabaseClient({ url: config.supabase.url, key: config.supabase.serviceRoleKey })
    : null;
  if (supabase && config.nodeEnv === 'production') {
    await requireBackendSchema(supabase);
  }

  // 5. Create BullMQ queue (producer + consumer on same Redis)
  const queue = new BullMQQueue({
    name: config.queueName,
    connection: {
      host: config.redis.host,
      port: config.redis.port,
      password: config.redis.password,
      db: config.redis.db,
      username: config.redis.username,
      ...(config.redis.tls ? { tls: config.redis.ca ? { ca: config.redis.ca } : {} } : {}),
    },
  });

  const paymentReconciliation = createPaymentReconciliationJobRunner(config, logger);
  const lowStockAlerts = createLowStockAlertJobRunner(config, logger);
  const staleOrderCleanup = createStaleOrderCleanupJobRunner(config, logger);

  // 6. Build dependency container (the worker's "port" bundle)
  const deps: WorkerDeps = {
    logger,
    queue,
    paymentReconciliation,
    lowStockAlerts,
    staleOrderCleanup,
  };

  // 7. Register job processors only when the runtime should consume jobs.
  let emailQueue: BullMQQueue | undefined;
  if (config.consumer.enabled) {
    if (supabase) {
      const emailQueueName = config.emailQueueName ?? 'ecomsaas';
      if (emailQueueName === config.queueName) {
        throw new Error('EMAIL_QUEUE_NAME must differ from the automation QUEUE_NAME');
      }
      emailQueue = new BullMQQueue({
        name: emailQueueName,
        connection: {
          host: config.redis.host,
          port: config.redis.port,
          password: config.redis.password,
          db: config.redis.db,
          username: config.redis.username,
          ...(config.redis.tls ? { tls: config.redis.ca ? { ca: config.redis.ca } : {} } : {}),
        },
      });
      const { sender } = createEmailSender({
        ...config.email,
        idempotencyScope: config.supabase?.url,
      });
      new EmailJobHandlers(sender, emailQueue, new SupabaseNotificationDeliveryStore(supabase), {
        log: (message) => logger.info(message),
      }).register();
    }
    queue.process<PaymentReconciliationData>(WORKER_JOBS.PAYMENT_RECONCILIATION, async (job) =>
      processPaymentReconciliation(job, deps)
    );

    queue.process<LowStockAlertData>(WORKER_JOBS.LOW_STOCK_ALERTS, async (job) =>
      processLowStockAlerts(job, deps)
    );

    queue.process<StaleOrderCleanupData>(WORKER_JOBS.STALE_ORDER_CLEANUP, async (job) =>
      processStaleOrderCleanup(job, deps)
    );

    logger.info('Job processors registered');
  } else {
    logger.info('Job processors disabled for scheduler-only runtime');
  }

  // 8. Optionally start in-process cron scheduler.
  // In production, Cloud Scheduler is the single source of truth and triggers
  // jobs via the API's /internal/jobs/* endpoints. This in-process scheduler
  // exists for local development and self-contained deployments.
  let stopCrons: () => void = () => {};
  if (config.scheduler.enabled) {
    stopCrons = startScheduler(deps);
    logger.info('In-process cron scheduler started');
  } else {
    logger.info('In-process cron scheduler disabled for this runtime mode');
  }

  // 9. Graceful shutdown
  let shuttingDown = false;

  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;

    logger.info(`Received ${signal} — shutting down gracefully…`);

    stopCrons();

    try {
      await queue.close();
      await emailQueue?.close();
      logger.info('Queue connections closed');
    } catch {
      logger.error('Error closing queue');
    }

    process.exit(0);
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));

  logger.info('Worker ready');
}

main().catch((error: unknown) => {
  // Logger may not exist if config resolution failed
  const fallback = createLogger({ name: 'worker' });
  // The image safety check relies on this fixed refusal, never the error payload.
  fallback.fatal(
    error instanceof StripeTestKeyRequiredError
      ? StripeTestKeyRequiredError.description
      : 'Worker failed to start. Check configuration and service readiness.'
  );
  process.exit(1);
});
