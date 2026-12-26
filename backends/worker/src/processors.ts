import {
  WORKER_JOBS,
  DEFAULT_LOW_STOCK_THRESHOLD,
  DEFAULT_STALE_ORDER_MAX_AGE_HOURS,
} from '@ecomsaas/application/ports';
import type { Job } from '@ecomsaas/infrastructure/queue';
import { traceReconciliation } from '@ecomsaas/infrastructure/tracing';
import type { WorkerDeps } from './deps.js';

/**
 * Job name constants for scheduled/background work.
 *
 * These are shared between the scheduler (producer) and processor (consumer).
 */
export { WORKER_JOBS };
// ──────────────────────────────────────────────────
// Payment Reconciliation (hourly)
// ──────────────────────────────────────────────────

export interface PaymentReconciliationData {
  triggeredAt: string;
}

/**
 * Compares internal order payment statuses against the payment gateway.
 * Flags failed remote states for manual review and confirms successful payments.
 */
export async function processPaymentReconciliation(
  job: Job<PaymentReconciliationData>,
  { paymentReconciliation }: WorkerDeps
): Promise<void> {
  if (!paymentReconciliation) {
    throw new Error('Payment reconciliation runner not configured');
  }
  try {
    await traceReconciliation(paymentReconciliation, job.data.triggeredAt, {
      reconciliationJob: job.id,
      attemptNumber: job.attempts + 1,
    });
  } catch {
    // BullMQ keeps the thrown error. Do not persist raw provider errors in failed jobs.
    throw new Error('Payment reconciliation failed');
  }
}

// ──────────────────────────────────────────────────
// Low-Stock Alerts (daily)
// ──────────────────────────────────────────────────

export interface LowStockAlertData {
  triggeredAt: string;
  /** Stock threshold below which to alert. Defaults to 10. */
  threshold?: number;
}

/**
 * Scans product inventory for items below the stock threshold.
 * Sends notification emails to vendors.
 */
export async function processLowStockAlerts(
  job: Job<LowStockAlertData>,
  { logger, lowStockAlerts }: WorkerDeps
): Promise<void> {
  const threshold = job.data.threshold ?? DEFAULT_LOW_STOCK_THRESHOLD;
  const childLog = logger.child({ job: job.name, jobId: job.id });
  childLog.info('Scanning for low-stock products', {
    threshold,
    triggeredAt: job.data.triggeredAt,
  });

  if (!lowStockAlerts) {
    throw new Error('Low-stock alerts runner not configured');
  }

  const result = await lowStockAlerts.execute({
    triggeredAt: job.data.triggeredAt,
    threshold,
  });

  childLog.info('Low-stock alerts complete', {
    threshold,
    ...result,
  });
}

// ──────────────────────────────────────────────────
// Stale Order Cleanup (daily)
// ──────────────────────────────────────────────────

export interface StaleOrderCleanupData {
  triggeredAt: string;
  /** Max age in hours for pending orders before cancellation. Defaults to 72. */
  maxAgeHours?: number;
}

/**
 * Cancels orders stuck in the placed state beyond the configured threshold.
 * Restores reserved inventory within the same persistence boundary.
 */
export async function processStaleOrderCleanup(
  job: Job<StaleOrderCleanupData>,
  { logger, staleOrderCleanup }: WorkerDeps
): Promise<void> {
  const maxAgeHours = job.data.maxAgeHours ?? DEFAULT_STALE_ORDER_MAX_AGE_HOURS;
  const childLog = logger.child({ job: job.name, jobId: job.id });
  childLog.info('Scanning for stale orders', { maxAgeHours, triggeredAt: job.data.triggeredAt });

  if (!staleOrderCleanup) {
    throw new Error('Stale order cleanup runner not configured');
  }

  const result = await staleOrderCleanup.execute({
    triggeredAt: job.data.triggeredAt,
    maxAgeHours,
  });

  childLog.info('Stale order cleanup complete', {
    maxAgeHours,
    ...result,
  });
}
