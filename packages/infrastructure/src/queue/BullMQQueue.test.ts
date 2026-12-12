import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  processors: [] as Array<(job: unknown, token: string) => Promise<void>>,
}));
vi.mock('bullmq', () => ({
  Queue: class {},
  Worker: class {
    constructor(_name: string, processor: (job: unknown, token: string) => Promise<void>) {
      mocks.processors.push(processor);
    }
  },
  DelayedError: class extends Error {
    constructor() {
      super('bullmq:delayed');
    }
  },
}));
import { BullMQQueue } from './BullMQQueue';

describe('BullMQ notification lease recovery', () => {
  beforeEach(() => {
    mocks.processors.length = 0;
  });

  it('delays a busy delivery instead of completing it or consuming failure attempts', async () => {
    const queue = new BullMQQueue({ name: 'email', connection: { host: 'localhost' } });
    const busy = Object.assign(new Error('pending lease'), {
      name: 'NotificationDeliveryBusyError',
      retryAfterSeconds: 120,
    });
    const handler = vi.fn().mockRejectedValueOnce(busy).mockResolvedValueOnce(undefined);
    queue.process('email.order-confirmation', handler);
    const moveToDelayed = vi.fn().mockResolvedValue(undefined);
    const job = {
      id: 'job-1',
      name: 'email.order-confirmation',
      data: {},
      attemptsMade: 0,
      timestamp: 0,
      moveToDelayed,
    };
    const processor = mocks.processors[0];
    if (!processor) throw new Error('Worker processor was not registered');
    const now = Date.now();
    await expect(processor(job, 'worker-lock')).rejects.toThrow('bullmq:delayed');
    expect(moveToDelayed).toHaveBeenCalledWith(expect.any(Number), 'worker-lock');
    expect(moveToDelayed.mock.calls[0]?.[0]).toBeGreaterThanOrEqual(now + 120_000);
    await expect(processor(job, 'worker-lock')).resolves.toBeUndefined();
    expect(handler).toHaveBeenCalledTimes(2);
    expect(moveToDelayed).toHaveBeenCalledTimes(1);
  });
});
