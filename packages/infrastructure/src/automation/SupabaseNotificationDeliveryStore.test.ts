import { describe, expect, it, vi } from 'vitest';
import { SupabaseNotificationDeliveryStore } from './SupabaseNotificationDeliveryStore';
import type { SupabaseClient } from '../database';

describe('SupabaseNotificationDeliveryStore', () => {
  it.each([
    { status: 'claimed', leaseToken: 'lease-1' },
    { status: 'busy', retryAfterSeconds: 100 },
    { status: 'already_sent' },
  ])('preserves the claim outcome $status', async (outcome) => {
    const rpc = vi.fn().mockResolvedValue({ data: outcome, error: null });
    const store = new SupabaseNotificationDeliveryStore({ rpc } as unknown as SupabaseClient);
    await expect(store.claim({ channel: 'email', idempotencyKey: 'order-1' })).resolves.toEqual(
      outcome
    );
  });

  it('fails closed against the obsolete boolean RPC response', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: false, error: null });
    const store = new SupabaseNotificationDeliveryStore({ rpc } as unknown as SupabaseClient);
    await expect(store.claim({ channel: 'email', idempotencyKey: 'order-1' })).rejects.toThrow(
      'apply notification recovery migration'
    );
  });

  it('fences completion by lease token and pending status', async () => {
    const query = {
      update: vi.fn(),
      eq: vi.fn(),
      select: vi.fn().mockResolvedValue({ data: [{ id: 'claim-1' }], error: null }),
    };
    query.update.mockReturnValue(query);
    query.eq.mockReturnValue(query);
    const store = new SupabaseNotificationDeliveryStore({
      from: vi.fn().mockReturnValue(query),
    } as unknown as SupabaseClient);
    await store.markDelivered({
      channel: 'email',
      idempotencyKey: 'order-1',
      leaseToken: 'owner-1',
    });
    expect(query.eq).toHaveBeenCalledWith('claim_token', 'owner-1');
    expect(query.eq).toHaveBeenCalledWith('status', 'pending');
    query.select.mockResolvedValueOnce({ data: [], error: null });
    await expect(
      store.markFailed({
        channel: 'email',
        idempotencyKey: 'order-1',
        leaseToken: 'old-owner',
        errorMessage: 'send failed',
      })
    ).rejects.toThrow('lease was lost');
  });
});
