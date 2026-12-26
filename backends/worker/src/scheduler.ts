import { Cron } from 'croner';
import { traceOperation } from '@ecomsaas/infrastructure/tracing';
import type { WorkerDeps } from './deps.js';
import {
  WORKER_JOBS,
  DEFAULT_LOW_STOCK_THRESHOLD,
  DEFAULT_STALE_ORDER_MAX_AGE_HOURS,
} from '@ecomsaas/application/ports';

/**
 * Cron schedule definitions.
 *
 * Each entry maps a cron expression to a job name + default data factory.
 * The scheduler enqueues jobs into BullMQ; the worker processes them.
 */
const SCHEDULES = [
  {
    name: WORKER_JOBS.PAYMENT_RECONCILIATION,
    /** Every hour at minute 0 (UTC) */
    cron: '0 * * * *',
    data: () => ({ triggeredAt: new Date().toISOString() }),
  },
  {
    name: WORKER_JOBS.LOW_STOCK_ALERTS,
    /** Daily at 06:00 UTC */
    cron: '0 6 * * *',
    data: () => ({ triggeredAt: new Date().toISOString(), threshold: DEFAULT_LOW_STOCK_THRESHOLD }),
  },
  {
    name: WORKER_JOBS.STALE_ORDER_CLEANUP,
    /** Daily at 03:00 UTC */
    cron: '0 3 * * *',
    data: () => ({
      triggeredAt: new Date().toISOString(),
      maxAgeHours: DEFAULT_STALE_ORDER_MAX_AGE_HOURS,
    }),
  },
] as const;

/**
 * Start all cron schedules. Returns a stop function that cancels all crons.
 */
export function startScheduler({ queue, logger }: WorkerDeps): () => void {
  const jobs: Cron[] = [];

  for (const schedule of SCHEDULES) {
    const cronJob = new Cron(schedule.cron, { timezone: 'UTC' }, async () => {
      try {
        if (schedule.name === WORKER_JOBS.PAYMENT_RECONCILIATION) {
          await traceOperation(
            'reconciliation.dispatch',
            {},
            () => queue.add(schedule.name, schedule.data()),
            (reconciliationJob) => ({ outcome: 'queued', reconciliationJob })
          );
          return;
        }
        const jobId = await queue.add(schedule.name, schedule.data());
        logger.info(`Scheduled job enqueued: ${schedule.name}`, { jobId });
      } catch {
        logger.error(`Failed to enqueue scheduled job: ${schedule.name}`);
      }
    });

    jobs.push(cronJob);
    logger.info(`Cron registered: ${schedule.name}`, { cron: schedule.cron });
  }

  return () => {
    for (const job of jobs) {
      job.stop();
    }
    logger.info('All cron schedules stopped');
  };
}
