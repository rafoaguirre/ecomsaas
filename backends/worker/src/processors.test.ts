import { describe, it, expect, vi } from 'vitest';
import type { Job } from '@ecomsaas/infrastructure/queue';
import type { WorkerDeps } from './deps.js';
import {
  processPaymentReconciliation,
  processLowStockAlerts,
  processStaleOrderCleanup,
  type PaymentReconciliationData,
  type LowStockAlertData,
  type StaleOrderCleanupData,
} from './processors.js';

function createMockLogger() {
  return {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    fatal: vi.fn(),
    child: vi.fn().mockReturnThis(),
  };
}

function createMockQueue() {
  return {
    add: vi.fn().mockResolvedValue('job-1'),
    process: vi.fn(),
    size: vi.fn().mockResolvedValue(0),
    clear: vi.fn(),
    close: vi.fn(),
  };
}

function createMockPaymentReconciliation() {
  return {
    execute: vi.fn().mockResolvedValue({
      ordersEvaluated: 2,
      ordersConfirmed: 1,
      ordersFlagged: 1,
      paymentStatusesUpdated: 0,
      ordersSkipped: 0,
    }),
  };
}

function createMockLowStockAlerts() {
  return {
    execute: vi.fn().mockResolvedValue({
      storesEvaluated: 1,
      alertsSent: 1,
      storesSkipped: 0,
      productsFlagged: 2,
    }),
  };
}

function createMockStaleOrderCleanup() {
  return {
    execute: vi.fn().mockResolvedValue({
      ordersEvaluated: 2,
      ordersCancelled: 1,
      ordersSkipped: 1,
      unitsReleased: 3,
    }),
  };
}

function createDeps(overrides?: Partial<WorkerDeps>): {
  deps: WorkerDeps;
  logger: ReturnType<typeof createMockLogger>;
  paymentReconciliation: ReturnType<typeof createMockPaymentReconciliation>;
  lowStockAlerts: ReturnType<typeof createMockLowStockAlerts>;
  staleOrderCleanup: ReturnType<typeof createMockStaleOrderCleanup>;
} {
  const logger = createMockLogger();
  const queue = createMockQueue();
  const paymentReconciliation = createMockPaymentReconciliation();
  const lowStockAlerts = createMockLowStockAlerts();
  const staleOrderCleanup = createMockStaleOrderCleanup();
  return {
    deps: {
      logger,
      queue,
      paymentReconciliation,
      lowStockAlerts,
      staleOrderCleanup,
      ...overrides,
    } as WorkerDeps,
    logger,
    paymentReconciliation,
    lowStockAlerts,
    staleOrderCleanup,
  };
}

function makeJob<T>(name: string, data: T): Job<T> {
  return { id: 'test-1', name, data, attempts: 0, timestamp: Date.now() };
}

describe('processors', () => {
  describe('processPaymentReconciliation', () => {
    it('should delegate to the payment reconciliation runner', async () => {
      const { deps, paymentReconciliation } = createDeps();
      const job = makeJob<PaymentReconciliationData>('cron.payment-reconciliation', {
        triggeredAt: '2026-04-15T00:00:00.000Z',
      });
      const log = vi.spyOn(console, 'log').mockImplementation(() => {});
      try {
        paymentReconciliation.execute.mockImplementationOnce(async (_, report) => {
          report('fixture-order', 'confirmed');
          return {
            ordersEvaluated: 1,
            ordersConfirmed: 1,
            ordersFlagged: 0,
            paymentStatusesUpdated: 0,
            ordersSkipped: 0,
          };
        });
        await processPaymentReconciliation(job, deps);
        expect(paymentReconciliation.execute).toHaveBeenCalledWith(
          { triggeredAt: job.data.triggeredAt },
          expect.any(Function)
        );
        paymentReconciliation.execute.mockRejectedValueOnce(new Error('private provider failure'));
        await expect(processPaymentReconciliation({ ...job, attempts: 1 }, deps)).rejects.toThrow(
          'Payment reconciliation failed'
        );
        const events = log.mock.calls.map(([line]) => JSON.parse(line as string));
        expect(events.map((e) => [e.stage, e.outcome, e.attemptNumber])).toEqual([
          ['reconciliation.run', 'started', 1],
          ['reconciliation.order', 'confirmed', 1],
          ['reconciliation.run', 'ok', 1],
          ['reconciliation.run', 'started', 2],
          ['reconciliation.run', 'error', 2],
        ]);
        expect(events[2]).toMatchObject({
          ordersEvaluated: 1,
          ordersConfirmed: 1,
          ordersFlagged: 0,
          paymentStatusesUpdated: 0,
          ordersSkipped: 0,
        });
        expect(events[0].reconciliationJob).toMatch(/^[a-f0-9]{32}$/);
        expect(new Set(events.map((e) => e.reconciliationJob)).size).toBe(1);
        expect(JSON.stringify(events)).not.toMatch(/test-1|fixture-order|private provider failure/);
      } finally {
        log.mockRestore();
      }
    });

    it('should reject when the payment reconciliation runner is not configured', async () => {
      const { deps } = createDeps({ paymentReconciliation: undefined });
      const job = makeJob<PaymentReconciliationData>('cron.payment-reconciliation', {
        triggeredAt: '2026-04-15T00:00:00.000Z',
      });

      await expect(processPaymentReconciliation(job, deps)).rejects.toThrow(
        'Payment reconciliation runner not configured'
      );
    });
  });

  describe('processLowStockAlerts', () => {
    it('should delegate to the low-stock alert runner with the default threshold', async () => {
      const { deps, logger, lowStockAlerts } = createDeps();
      const job = makeJob<LowStockAlertData>('cron.low-stock-alerts', {
        triggeredAt: '2026-04-15T06:00:00.000Z',
      });

      await processLowStockAlerts(job, deps);

      expect(lowStockAlerts.execute).toHaveBeenCalledWith({
        triggeredAt: '2026-04-15T06:00:00.000Z',
        threshold: 10,
      });

      expect(logger.info).toHaveBeenCalledWith(
        'Scanning for low-stock products',
        expect.objectContaining({ threshold: 10 })
      );
      expect(logger.info).toHaveBeenCalledWith(
        'Low-stock alerts complete',
        expect.objectContaining({ threshold: 10, alertsSent: 1 })
      );
    });

    it('should use custom threshold', async () => {
      const { deps, logger, lowStockAlerts } = createDeps();
      const job = makeJob<LowStockAlertData>('cron.low-stock-alerts', {
        triggeredAt: '2026-04-15T06:00:00.000Z',
        threshold: 5,
      });

      await processLowStockAlerts(job, deps);

      expect(lowStockAlerts.execute).toHaveBeenCalledWith({
        triggeredAt: '2026-04-15T06:00:00.000Z',
        threshold: 5,
      });

      expect(logger.info).toHaveBeenCalledWith(
        'Scanning for low-stock products',
        expect.objectContaining({ threshold: 5 })
      );
    });

    it('should reject when the low-stock alert runner is not configured', async () => {
      const { deps } = createDeps({ lowStockAlerts: undefined });
      const job = makeJob<LowStockAlertData>('cron.low-stock-alerts', {
        triggeredAt: '2026-04-15T06:00:00.000Z',
      });

      await expect(processLowStockAlerts(job, deps)).rejects.toThrow(
        'Low-stock alerts runner not configured'
      );
    });
  });

  describe('processStaleOrderCleanup', () => {
    it('should delegate to the stale-order cleanup runner with the default maxAgeHours', async () => {
      const { deps, logger, staleOrderCleanup } = createDeps();
      const job = makeJob<StaleOrderCleanupData>('cron.stale-order-cleanup', {
        triggeredAt: '2026-04-15T03:00:00.000Z',
      });

      await processStaleOrderCleanup(job, deps);

      expect(staleOrderCleanup.execute).toHaveBeenCalledWith({
        triggeredAt: '2026-04-15T03:00:00.000Z',
        maxAgeHours: 72,
      });

      expect(logger.info).toHaveBeenCalledWith(
        'Scanning for stale orders',
        expect.objectContaining({ maxAgeHours: 72 })
      );
      expect(logger.info).toHaveBeenCalledWith(
        'Stale order cleanup complete',
        expect.objectContaining({ maxAgeHours: 72, ordersCancelled: 1 })
      );
    });

    it('should use custom maxAgeHours', async () => {
      const { deps, logger, staleOrderCleanup } = createDeps();
      const job = makeJob<StaleOrderCleanupData>('cron.stale-order-cleanup', {
        triggeredAt: '2026-04-15T03:00:00.000Z',
        maxAgeHours: 24,
      });

      await processStaleOrderCleanup(job, deps);

      expect(staleOrderCleanup.execute).toHaveBeenCalledWith({
        triggeredAt: '2026-04-15T03:00:00.000Z',
        maxAgeHours: 24,
      });

      expect(logger.info).toHaveBeenCalledWith(
        'Scanning for stale orders',
        expect.objectContaining({ maxAgeHours: 24 })
      );
    });

    it('should reject when the stale-order cleanup runner is not configured', async () => {
      const { deps } = createDeps({ staleOrderCleanup: undefined });
      const job = makeJob<StaleOrderCleanupData>('cron.stale-order-cleanup', {
        triggeredAt: '2026-04-15T03:00:00.000Z',
      });

      await expect(processStaleOrderCleanup(job, deps)).rejects.toThrow(
        'Stale order cleanup runner not configured'
      );
    });
  });
});
