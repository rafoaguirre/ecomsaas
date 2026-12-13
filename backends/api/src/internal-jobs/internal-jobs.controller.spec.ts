import { describe, it, expect, vi } from 'vitest';
import { InternalJobsController } from './internal-jobs.controller';

describe('automation deployment modes', () => {
  function setup(queued: boolean) {
    const runners = [0, 1, 2].map(() => ({
      execute: vi.fn().mockResolvedValue({ completed: true }),
    }));
    const queue = { dispatch: vi.fn().mockResolvedValue({ jobId: 'durable-job' }) };
    const controller = new InternalJobsController(
      runners[0] as never,
      runners[1] as never,
      runners[2] as never,
      queued ? (queue as never) : null
    );
    return { controller, runners, queue };
  }

  it('demo executes the three use cases inline', async () => {
    const { controller, runners, queue } = setup(false);
    await controller.runPaymentReconciliation();
    await controller.runLowStockAlerts();
    await controller.runStaleOrderCleanup();
    for (const runner of runners) expect(runner.execute).toHaveBeenCalledTimes(1);
    expect(queue.dispatch).not.toHaveBeenCalled();
  });

  it('scale acknowledges only after Redis accepts each job for its worker', async () => {
    const { controller, runners, queue } = setup(true);
    expect((await controller.runPaymentReconciliation()).result).toEqual({
      queued: true,
      jobId: 'durable-job',
    });
    await controller.runLowStockAlerts();
    await controller.runStaleOrderCleanup();
    expect(queue.dispatch.mock.calls.map(([name]) => name)).toEqual([
      'cron.payment-reconciliation',
      'cron.low-stock-alerts',
      'cron.stale-order-cleanup',
    ]);
    for (const runner of runners) expect(runner.execute).not.toHaveBeenCalled();
    queue.dispatch.mockRejectedValueOnce(new Error('Redis unavailable'));
    await expect(controller.runPaymentReconciliation()).rejects.toThrow('Redis unavailable');
  });
});
