import { afterEach, describe, expect, it, vi } from 'vitest';
import type { JobProcessor } from '../queue';
import { createEmailSender } from './createEmailSender';
import { EmailJobHandlers, EMAIL_JOBS } from './EmailJobHandlers';

const event = {
  customerEmail: 'buyer@example.test',
  customerName: 'Buyer',
  orderRef: 'order-fixture',
  previousStatus: 'NEW',
  newStatus: 'PLACED',
  totalFormatted: '$1.00',
  items: [],
  idempotencyKey: 'event-fixture',
};

function setup(scope = 'https://db.example.test') {
  const handlers = new Map<string, JobProcessor<typeof event>>();
  const delivery = {
    claim: vi.fn().mockResolvedValue({ status: 'claimed', leaseToken: 'lease' }),
    markFailed: vi.fn(),
    markDelivered: vi.fn(),
  };
  const { sender } = createEmailSender({ apiKey: 'fixture', idempotencyScope: scope });
  new EmailJobHandlers(
    sender,
    {
      process(name, handler) {
        handlers.set(name, handler as JobProcessor<typeof event>);
      },
    },
    delivery,
    { log: vi.fn() }
  ).register();
  async function run(
    id: string,
    name: string = EMAIL_JOBS.ORDER_STATUS_UPDATE,
    data = event,
    attempts = 0
  ) {
    const handler = handlers.get(name);
    if (!handler) throw new Error('Missing handler');
    await handler({ id, name, data, attempts, timestamp: 0 });
  }
  return { run, delivery };
}

describe('queued Resend order deliveries', () => {
  afterEach(() => vi.restoreAllMocks());

  it.each(['{"id":', '{}', 'null', '[]', '{"id":0}', '{"id":"   "}', '{"id":"bad id"}', ''])(
    'holds an unusable success receipt (%j) without marking the event sent',
    async (body) => {
      const request = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(body));
      const { run, delivery } = setup();
      await expect(run('first')).rejects.toMatchObject({
        name: 'PermanentJobError',
        message: 'Delivery receipt uncertain',
      });
      expect(request).toHaveBeenCalledOnce();
      expect(delivery.markDelivered).not.toHaveBeenCalled();
      expect(delivery.markFailed).toHaveBeenCalledWith(
        expect.objectContaining({
          channel: EMAIL_JOBS.ORDER_STATUS_UPDATE,
          idempotencyKey: event.idempotencyKey,
          leaseToken: 'lease',
          suspendRetries: true,
          errorMessage: 'Delivery receipt uncertain',
        })
      );
    }
  );

  it('correlates retries, held deliveries, duplicate suppression and redispatch without recipient data', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const request = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response('private-response', { status: 503 }))
      .mockResolvedValueOnce(new Response('private-response', { status: 403 }));
    const { run, delivery } = setup();
    await expect(run('fixture-job')).rejects.toThrow('503');
    await expect(
      run('fixture-job', EMAIL_JOBS.ORDER_STATUS_UPDATE, event, 1)
    ).rejects.toMatchObject({ name: 'PermanentJobError' });
    delivery.claim
      .mockResolvedValueOnce({ status: 'busy', retryAfterSeconds: 5 })
      .mockResolvedValueOnce({ status: 'already_sent' });
    await expect(run('second-job')).rejects.toMatchObject({
      name: 'NotificationDeliveryBusyError',
    });
    await run('second-job');
    const events = log.mock.calls
      .map(([line]) => JSON.parse(line as string))
      .filter((row) => row.outcome !== 'started');
    expect(events.map((e) => [e.outcome, e.attemptNumber])).toEqual([
      ['error', 1],
      ['held', 2],
      ['deferred', 1],
      ['duplicate', 1],
    ]);
    expect(new Set(events.map((e) => e.emailJob)).size).toBe(2);
    expect(new Set(events.map((e) => e.notification)).size).toBe(1);
    expect(events[0].notification).toMatch(/^[a-f0-9]{32}$/);
    expect(JSON.stringify(log.mock.calls)).not.toMatch(
      /fixture|private-response|Buyer|buyer@example|lease|second-job/
    );
    expect(request).toHaveBeenCalledTimes(2);
    expect(delivery.markFailed).toHaveBeenLastCalledWith(
      expect.objectContaining({ suspendRetries: true })
    );
  });

  it('keeps the job terminal if the database cannot persist a hold', async () => {
    const request = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({}));
    const { run, delivery } = setup();
    delivery.markFailed.mockRejectedValueOnce(new Error('private database detail'));
    await expect(run('first')).rejects.toMatchObject({
      name: 'PermanentJobError',
      message: 'Delivery hold could not be recorded',
    });
    expect(request).toHaveBeenCalledOnce();
    expect(delivery.markDelivered).not.toHaveBeenCalled();
  });

  it('holds a lost provider response and discards any transport details', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('private transport detail'));
    const { run, delivery } = setup();
    await expect(run('first', EMAIL_JOBS.ORDER_CONFIRMATION)).rejects.toMatchObject({
      name: 'PermanentJobError',
      message: 'Delivery receipt uncertain',
    });
    expect(delivery.markDelivered).not.toHaveBeenCalled();
    expect(delivery.markFailed).toHaveBeenCalledWith(
      expect.objectContaining({
        suspendRetries: true,
        errorMessage: 'Delivery receipt uncertain',
      })
    );
  });

  it('reuses an opaque key across jobs and leases and separates events, channels and projects', async () => {
    const request = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response('private detail', { status: 429 }))
      .mockImplementation(async () => Response.json({ id: 'msg_123' }));
    const { run, delivery } = setup();
    await expect(run('first')).rejects.toThrow('Email provider HTTP 429');
    expect(delivery.markFailed).toHaveBeenCalledWith(
      expect.objectContaining({ suspendRetries: false })
    );
    delivery.claim.mockResolvedValue({ status: 'claimed', leaseToken: 'new-lease' });
    await run('new-job');
    expect(delivery.markDelivered).toHaveBeenCalledWith(
      expect.objectContaining({ leaseToken: 'new-lease' })
    );
    await run('first', EMAIL_JOBS.ORDER_STATUS_UPDATE, {
      ...event,
      idempotencyKey: 'second-event',
    });
    await run('first', EMAIL_JOBS.ORDER_CONFIRMATION);
    await setup('https://another.example.test').run('first');
    const keys = request.mock.calls.map(([, options]) => {
      const key = new Headers(options?.headers).get('Idempotency-Key');
      expect(key).toMatch(/^ecomsaas\/[a-f0-9]{64}$/);
      expect(options?.body).not.toContain(event.idempotencyKey);
      return key;
    });
    expect(keys[0]).toBe(keys[1]);
    expect(new Set(keys).size).toBe(4);
  });

  it.each([
    ['invalid_idempotent_request', true],
    ['concurrent_idempotent_requests', false],
  ] as const)(
    'classifies provider conflict %s without copying the body',
    async (name, permanent) => {
      vi.spyOn(globalThis, 'fetch').mockResolvedValue(
        Response.json({ name, message: 'private detail' }, { status: 409 })
      );
      const { run, delivery } = setup();
      await expect(run('first')).rejects.toMatchObject({
        name: permanent ? 'PermanentJobError' : 'Error',
        message: 'Email provider HTTP 409',
      });
      expect(delivery.markFailed).toHaveBeenCalledWith(
        expect.objectContaining({
          suspendRetries: permanent,
          errorMessage: 'Email provider HTTP 409',
        })
      );
    }
  );
});
