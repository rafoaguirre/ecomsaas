import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  class Endpoint {
    client = { status: 'ready' };
    blockingClient = { status: 'ready' };
    on = vi.fn<(event: string, report: () => void) => void>();
    waitUntilReady = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
    getBackend() {
      return {
        client: Promise.resolve(this.client),
        blockingClient: Promise.resolve(this.blockingClient),
      };
    }
    close = vi.fn().mockResolvedValue(undefined);
    run = vi.fn().mockResolvedValue(undefined);
  }
  return {
    Endpoint,
    producers: [] as Endpoint[],
    consumers: [] as Endpoint[],
    autorun: [] as boolean[],
    add: vi.fn().mockResolvedValue({ id: 'job' }),
    processors: [] as Array<(job: unknown, token: string) => Promise<void>>,
  };
});
vi.mock('bullmq', () => ({
  Queue: class extends mocks.Endpoint {
    constructor() {
      super();
      mocks.producers.push(this);
    }
    add = mocks.add;
  },
  UnrecoverableError: class extends Error {
    override name = 'UnrecoverableError';
  },
  Worker: class extends mocks.Endpoint {
    constructor(
      _name: string,
      processor: (job: unknown, token: string) => Promise<void>,
      options: { autorun: boolean }
    ) {
      super();
      mocks.consumers.push(this);
      mocks.autorun.push(options.autorun);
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
  it('limits retention of email failures without changing automation options', async () => {
    const queue = new BullMQQueue({ name: 'email', connection: {} });
    await queue.add('email.order-status-update', {}, { attempts: 2 });
    expect(mocks.add).toHaveBeenLastCalledWith(
      'email.order-status-update',
      {},
      {
        attempts: 2,
        removeOnFail: { age: 604800, count: 500 },
      }
    );
    await queue.add('reconcile', {});
    expect(mocks.add).toHaveBeenLastCalledWith('reconcile', {}, {});
  });

  it('prevents a terminal delivery from consuming more BullMQ attempts', async () => {
    const queue = new BullMQQueue({ name: 'email', connection: {} });
    queue.process(
      'email.send',
      vi
        .fn()
        .mockRejectedValue(
          Object.assign(new Error('private detail'), { name: 'PermanentJobError' })
        )
    );
    const processor = mocks.processors[0];
    if (!processor) throw new Error('Worker processor was not registered');
    await expect(processor({ name: 'email.send' }, 'lock')).rejects.toMatchObject({
      name: 'UnrecoverableError',
      message: 'Job held for review',
    });
  });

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

describe('Redis queue startup', () => {
  function connection(role: 'producers' | 'consumers', index = 0) {
    const endpoint = mocks[role][index];
    if (!endpoint) throw new Error('Missing test connection');
    return endpoint;
  }
  const make = () => new BullMQQueue({ name: 'fixture', connection: {}, deferProcessing: true });
  const register = (queue: BullMQQueue) => queue.process('fixture', async () => {});

  beforeEach(() => {
    mocks.producers.length = mocks.consumers.length = mocks.autorun.length = 0;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('leaves inline consumers on automatic startup', () => {
    register(new BullMQQueue({ name: 'inline', connection: {} }));
    expect(mocks.autorun).toEqual([true]);
  });

  it('starts a scheduler with only its producer connected', async () => {
    await BullMQQueue.startTogether([make()]);
    expect(connection('producers').waitUntilReady).toHaveBeenCalledOnce();
    expect(mocks.consumers).toHaveLength(0);
  });

  it('defers both consumers until the last email connection is ready', async () => {
    const queues = [make(), make()];
    queues.forEach(register);
    expect(mocks.autorun).toEqual([false, false]);
    let release!: () => void;
    connection('consumers', 1).waitUntilReady.mockReturnValue(
      new Promise<void>((resolve) => {
        release = resolve;
      })
    );
    const startup = BullMQQueue.startTogether(queues);
    for (const endpoint of [...mocks.producers, ...mocks.consumers]) {
      expect(endpoint.waitUntilReady).toHaveBeenCalledOnce();
      expect(endpoint.run).not.toHaveBeenCalled();
    }
    release();
    await startup;
    for (const consumer of mocks.consumers) expect(consumer.run).toHaveBeenCalledOnce();
  });

  it.each(['producer', 'consumer', 'blocking'] as const)(
    'refuses a disconnected %s and closes every queue',
    async (role) => {
      const queues = [make(), make()];
      queues.forEach(register);
      const endpoint = role === 'producer' ? connection('producers') : connection('consumers', 1);
      const client = role === 'blocking' ? endpoint.blockingClient : endpoint.client;
      client.status = 'reconnecting';
      await expect(BullMQQueue.startTogether(queues)).rejects.toThrow('Redis queue startup failed');
      for (const connection of [...mocks.producers, ...mocks.consumers]) {
        expect(connection.close).toHaveBeenCalledOnce();
        expect(connection.run).not.toHaveBeenCalled();
      }
    }
  );

  it('bounds cleanup and never starts late after a timeout', async () => {
    vi.useFakeTimers();
    const queue = make();
    register(queue);
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    connection('consumers').waitUntilReady.mockReturnValue(pending);
    connection('producers').close.mockReturnValue(pending);
    const failed = expect(BullMQQueue.startTogether([queue])).rejects.toThrow(
      'Redis queue startup failed'
    );
    await vi.advanceTimersByTimeAsync(11000);
    await failed;
    release();
    await vi.advanceTimersByTimeAsync(1);
    expect(connection('consumers').run).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('hides a connection rejection even when cleanup rejects', async () => {
    const queue = make();
    register(queue);
    const failure = new Error('private marker');
    connection('producers').waitUntilReady.mockRejectedValue(failure);
    connection('consumers').close.mockRejectedValue(failure);
    await expect(BullMQQueue.startTogether([queue])).rejects.toThrow('Redis queue startup failed');
    expect(connection('producers').close).toHaveBeenCalledOnce();
    expect(connection('consumers').close).toHaveBeenCalledWith(true);
  });
});
