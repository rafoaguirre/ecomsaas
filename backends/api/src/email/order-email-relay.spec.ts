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
