import { redisErrorReporter } from '../redis-errors';
import {
  Queue as BullQueue,
  Worker,
  DelayedError,
  UnrecoverableError,
  type ConnectionOptions,
  type JobsOptions,
} from 'bullmq';
import type { JobDispatcher, JobDispatchReceipt } from '@ecomsaas/application/ports';
import type { Queue, Job, JobOptions, JobProcessor } from './Queue';
import { QueueError } from './Queue';

export const EMAIL_FAILURE_RETENTION = 500;

/**
 * BullMQ-backed queue implementation.
 *
 * Uses a BullMQ Queue (producer) and a lazily-created Worker (consumer)
 * sharing the same Redis connection. Handlers are dispatched by job name
 * via an internal registry, preventing jobs from being silently dropped.
 */
export class BullMQQueue implements Queue, JobDispatcher {
  private readonly queue: BullQueue;
  private readonly handlers = new Map<string, JobProcessor<unknown>>();
  private worker: Worker | null = null;
  private readonly connection: ConnectionOptions;
  private readonly queueName: string;
  private readonly deferProcessing: boolean;
  private readonly reportConsumerError = redisErrorReporter('consumer');

  constructor(options: {
    name: string;
    connection: ConnectionOptions;
    defaultJobOptions?: JobsOptions;
    /** Require startTogether before consuming. Inline consumers start immediately by default. */
    deferProcessing?: boolean;
  }) {
    this.deferProcessing = options.deferProcessing ?? false;
    this.queueName = options.name;
    this.connection = options.connection;
    this.queue = new BullQueue(options.name, {
      connection: options.connection,
      defaultJobOptions: options.defaultJobOptions ?? {
        attempts: 3,
        backoff: { type: 'exponential', delay: 1000 },
        removeOnComplete: { count: 1000 },
        removeOnFail: { count: 5000 },
      },
    });
    this.queue.on('error', redisErrorReporter('producer'));
  }

  async add<T = unknown>(name: string, data: T, options?: JobOptions): Promise<string> {
    if (!name) {
      throw new QueueError('Job name is required');
    }

    const jobOptions: JobsOptions = name.startsWith('email.')
      ? { removeOnFail: { age: 7 * 24 * 3600, count: EMAIL_FAILURE_RETENTION } }
      : {};

    if (options?.delay) {
      jobOptions.delay = options.delay;
    }

    if (options?.attempts) {
      jobOptions.attempts = options.attempts;
    }

    if (options?.deduplicationId) {
      jobOptions.jobId = options.deduplicationId;
    }

    const job = await this.queue.add(name, data, jobOptions);
    return job.id ?? name;
  }

  process<T = unknown>(name: string, handler: JobProcessor<T>): void {
    this.handlers.set(name, handler as JobProcessor<unknown>);
    this.ensureWorker();
  }

  private ensureWorker(): void {
    if (this.worker) return;

    this.worker = new Worker(
      this.queueName,
      async (bullJob, token) => {
        const handler = this.handlers.get(bullJob.name);
        if (!handler) {
          throw new QueueError(
            `No handler registered for job "${bullJob.name}" on queue "${this.queueName}"`
          );
        }

        const job: Job<unknown> = {
          id: bullJob.id ?? '',
          name: bullJob.name,
          data: bullJob.data,
          attempts: bullJob.attemptsMade,
          timestamp: bullJob.timestamp,
        };

        try {
          await handler(job);
        } catch (error) {
          if (error instanceof Error && error.name === 'PermanentJobError') {
            throw new UnrecoverableError('Job held for review');
          }
          // Application subpath bundles can contain separate class instances;
          // recognize the typed retry signal without depending on instanceof.
          if (
            error instanceof Error &&
            error.name === 'NotificationDeliveryBusyError' &&
            'retryAfterSeconds' in error &&
            typeof error.retryAfterSeconds === 'number' &&
            Number.isFinite(error.retryAfterSeconds)
          ) {
            await bullJob.moveToDelayed(
              Date.now() + Math.max(1, error.retryAfterSeconds) * 1000,
              token
            );
            // BullMQ must not complete the job or exhaust attempts while a
            // previous worker's durable lease is still active.
            throw new DelayedError();
          }
          throw error;
        }
      },
      { connection: this.connection, autorun: !this.deferProcessing }
    );
    this.worker.on('error', this.reportConsumerError);
  }

  /**
   * Start deferred consumers as a group. Register all processors first.
   * A partial connection must not claim work while another queue is unavailable.
   */
  static async startTogether(queues: readonly BullMQQueue[]): Promise<void> {
    try {
      const clients = await within(
        10_000,
        Promise.all(queues.map((queue) => queue.readyClients()))
      );
      // A connection that was ready earlier may have dropped during the wait.
      if (clients.flat().some((client) => client.status !== 'ready')) {
        throw new QueueError('Redis connection lost during startup');
      }
    } catch {
      // A broken socket must not stall shutdown past the startup deadline.
      const closing = queues.flatMap(({ queue, worker }) => [worker?.close(true), queue.close()]);
      await within(1_000, Promise.allSettled(closing)).catch(() => {});
      throw new QueueError('Redis queue startup failed');
    }

    for (const queue of queues) {
      if (queue.worker) void queue.worker.run().catch(queue.reportConsumerError);
    }
  }

  private async readyClients() {
    if (!this.deferProcessing) throw new QueueError('Expected deferred queue startup');
    await Promise.all([this.queue.waitUntilReady(), this.worker?.waitUntilReady()]);
    const producer = this.queue.getBackend().client;
    if (!this.worker) return [await producer];
    const consumer = this.worker.getBackend();
    const blocking = consumer.blockingClient;
    if (!blocking) throw new QueueError('Missing blocking connection');
    return Promise.all([producer, consumer.client, blocking]);
  }

  async size(): Promise<number> {
    const counts = await this.queue.getJobCounts('waiting', 'delayed', 'active');
    return (counts.waiting ?? 0) + (counts.delayed ?? 0) + (counts.active ?? 0);
  }

  async clear(): Promise<void> {
    await this.queue.obliterate({ force: true });
  }

  async close(): Promise<void> {
    if (this.worker) await this.worker.close();
    await this.queue.close();
  }

  /** Get the underlying BullMQ Queue instance (for Bull Board). */
  getBullQueue(): BullQueue {
    return this.queue;
  }

  async dispatch<TPayload>(jobName: string, payload: TPayload): Promise<JobDispatchReceipt> {
    const jobId = await this.add(jobName, payload);
    return { jobId };
  }
}

async function within<T>(milliseconds: number, work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new QueueError('Redis deadline exceeded')), milliseconds);
    });
    return await Promise.race([work, deadline]);
  } finally {
    clearTimeout(timer);
  }
}
