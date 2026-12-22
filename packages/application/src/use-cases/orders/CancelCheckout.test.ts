import { describe, expect, it, vi } from 'vitest';
import { NotFoundError } from '@ecomsaas/domain';
import type { CheckoutCancellationGateway, CheckoutCancellationStore } from '../../ports';
import { CancelCheckout } from './CancelCheckout';

const snapshot = {
  orderId: 'order',
  userId: 'buyer',
  storeId: 'store',
  paymentIntentId: 'pi_order',
  amount: '1250',
  currency: 'CAD',
  fingerprint: 'a'.repeat(64),
};

function fixture() {
  const step = vi
    .fn<CheckoutCancellationStore['cancellationStep']>()
    .mockImplementation(async (_, phase) => (phase === 'finish' ? 'cancelled' : 'ready'));
  const inspect = vi
    .fn<CheckoutCancellationGateway['inspectCancellation']>()
    .mockResolvedValue('unpaid');
  const cancel = vi
    .fn<CheckoutCancellationGateway['cancelUnpaidIntent']>()
    .mockResolvedValue('cancelled');
  const useCase = new CancelCheckout(
    { cancellationStep: step },
    { inspectCancellation: inspect, cancelUnpaidIntent: cancel }
  );
  return {
    step,
    inspect,
    cancel,
    run: () => useCase.execute(snapshot),
    phases: () => step.mock.calls.map(([, phase]) => phase),
  };
}

describe('CancelCheckout', () => {
  it('checks ownership before revealing an order or contacting Stripe', async () => {
    const f = fixture();
    f.step.mockResolvedValue('missing');
    await expect(f.run()).rejects.toBeInstanceOf(NotFoundError);
    expect(f.inspect).not.toHaveBeenCalled();
  });
  it.each(['busy', 'review', 'verify', 'cancelled'] as const)(
    'returns %s without a provider request',
    async (kind) => {
      const f = fixture();
      f.step.mockResolvedValue(kind);
      expect(await f.run()).toEqual({ kind });
      expect(f.inspect).not.toHaveBeenCalled();
      expect(f.cancel).not.toHaveBeenCalled();
    }
  );
  it('only commits after a claim and verified cancellation of the same intent', async () => {
    const f = fixture();
    f.cancel.mockImplementation(async () => {
      expect(f.phases()).toEqual(['inspect', 'claim']);
      return 'cancelled';
    });
    expect(await f.run()).toEqual({ kind: 'cancelled' });
    expect(f.phases()).toEqual(['inspect', 'claim', 'finish']);
    expect(f.inspect).toHaveBeenCalledWith(snapshot);
    expect(f.cancel).toHaveBeenCalledWith(snapshot);
  });
  it.each(['busy', 'verify', 'review', 'recorded', 'missing'] as const)(
    'respects a concurrent %s result when claiming',
    async (state) => {
      const f = fixture();
      f.step.mockResolvedValueOnce('ready').mockResolvedValueOnce(state);
      expect(await f.run()).toEqual({
        kind: state === 'missing' || state === 'recorded' ? 'review' : state,
      });
      expect(f.cancel).not.toHaveBeenCalled();
      expect(f.phases()).toEqual(['inspect', 'claim']);
    }
  );
  it.each(['review', 'verify'] as const)(
    'refuses to claim or finish on %s from the provider',
    async (kind) => {
      const f = fixture();
      f.inspect.mockResolvedValueOnce(kind);
      expect(await f.run()).toEqual({ kind });
      expect(f.phases()).toEqual(['inspect']);
      f.cancel.mockResolvedValueOnce(kind);
      expect(await f.run()).toEqual({ kind });
      expect(f.phases()).toEqual(['inspect', 'inspect', 'claim']);
    }
  );
  it('resumes after a lost reply only when the provider agrees with reconciliation', async () => {
    const f = fixture();
    f.step.mockResolvedValueOnce('recorded');
    expect(await f.run()).toEqual({ kind: 'review' });
    expect(f.phases()).toEqual(['inspect']);
    f.step.mockResolvedValueOnce('recorded').mockResolvedValueOnce('recorded');
    f.inspect.mockResolvedValueOnce('cancelled');
    expect(await f.run()).toEqual({ kind: 'cancelled' });
    expect(f.cancel).not.toHaveBeenCalled();
  });
  it('propagates a late successful payment from the final locked check', async () => {
    const f = fixture();
    f.step
      .mockResolvedValueOnce('ready')
      .mockResolvedValueOnce('ready')
      .mockResolvedValueOnce('verify');
    expect(await f.run()).toEqual({ kind: 'verify' });
  });
});
