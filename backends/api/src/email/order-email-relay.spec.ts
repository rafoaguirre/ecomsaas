import { it, expect, vi } from 'vitest';
import { OrderEmailRelay } from './order-email-relay';
it('publishes a committed event through the status handler with a stable delivery key', async () => {
  const event = { idempotencyKey: 'order-event-5', previousStatus: 'NEW', newStatus: 'PLACED' };
  const rpc = vi
    .fn()
    .mockReturnValue({ abortSignal: vi.fn().mockResolvedValue({ data: [event], error: null }) });
  const jobs = { dispatch: vi.fn().mockResolvedValue({ jobId: 'job' }) };
  await new OrderEmailRelay({ rpc } as never, jobs).flush();
  expect(rpc).toHaveBeenCalledWith('claim_order_emails', {});
  expect(jobs.dispatch).toHaveBeenCalledWith('email.order-status-update', event);
});

it('continues dispatch without waiting for the diagnostic read and handles an unavailable link', async () => {
  let release: () => void = () => {};
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  const event = {
    idempotencyKey: 'order-event-9007199254740993',
    customerEmail: 'buyer@example.test',
  };
  const query = {
    select: vi.fn().mockReturnThis(),
    in: vi.fn().mockReturnThis(),
    abortSignal: async () => {
      await blocked;
      return { data: [{ event_id: Number.MAX_SAFE_INTEGER + 1, order_id: 'unrelated-order' }] };
    },
  };
  const db = { rpc: () => ({ abortSignal: async () => ({ data: [event] }) }), from: () => query };
  const jobs = { dispatch: vi.fn().mockResolvedValue({ jobId: 'job' }) };
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  try {
    await new OrderEmailRelay(db as never, jobs).flush();
    expect(jobs.dispatch).toHaveBeenCalledExactlyOnceWith('email.order-status-update', event);
    release();
    await vi.waitFor(() => expect(JSON.stringify(log.mock.calls)).toContain('unavailable'));
    expect(JSON.stringify(log.mock.calls)).not.toMatch(
      /linked|unrelated-order|buyer@example|order-event-/
    );
  } finally {
    release();
    log.mockRestore();
  }
});

it('never retries the original dispatch on a failed link query or a broken trace sink', async () => {
  const db = {
    rpc: () => ({ abortSignal: async () => ({ data: [{ idempotencyKey: 'order-event-55' }] }) }),
    from: () => {
      throw new Error('read unavailable');
    },
  };
  const jobs = { dispatch: vi.fn().mockResolvedValue({ jobId: 'fixture' }) };
  const log = vi.spyOn(console, 'log').mockImplementation(() => {
    throw new Error('logging unavailable');
  });
  try {
    await new OrderEmailRelay(db as never, jobs).flush();
    expect(jobs.dispatch).toHaveBeenCalledOnce();
  } finally {
    log.mockRestore();
  }
});
