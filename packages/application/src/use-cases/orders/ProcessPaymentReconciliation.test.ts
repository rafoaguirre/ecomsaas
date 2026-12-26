import { beforeEach, describe, expect, it, vi } from 'vitest';
import { OrderModel, OrderStatus, PaymentMethod, PaymentStatus } from '@ecomsaas/domain';
import type { PaymentReconciliationGateway, PaymentReconciliationStore } from '../../ports';
import { ProcessPaymentReconciliation } from './ProcessPaymentReconciliation';

function createOrder(): OrderModel {
  return OrderModel.create({
    id: 'order-1',
    storeId: 'store-1',
    userId: 'user-1',
    referenceId: 'ORD-1',
    items: [
      {
        id: 'item-1',
        productId: 'product-1',
        productName: 'Coffee',
        quantity: 2,
        unitPrice: { amount: 1000n, currency: 'CAD' },
        subtotal: { amount: 2000n, currency: 'CAD' },
        total: { amount: 2000n, currency: 'CAD' },
        metadata: {},
      },
    ],
    payment: {
      method: PaymentMethod.Stripe,
      status: PaymentStatus.Initiated,
      amount: { amount: 2000n, currency: 'CAD' },
      provider: 'stripe',
      providerPaymentId: 'pi_123',
    },
  });
}

describe('ProcessPaymentReconciliation', () => {
  let store: PaymentReconciliationStore;
  let gateway: PaymentReconciliationGateway;
  let useCase: ProcessPaymentReconciliation;
  const triggeredAt = '2026-12-04T10:00:00.000Z';

  beforeEach(() => {
    store = {
      findOrdersNeedingReconciliation: vi
        .fn()
        .mockImplementation((after) => Promise.resolve(after ? [] : [createOrder()])),
      savePaymentOutcome: vi.fn().mockResolvedValue('saved'),
      holdUnverifiedPayment: vi.fn().mockResolvedValue('saved'),
    };
    gateway = {
      provider: 'stripe',
      lookupPaymentStatus: vi.fn().mockResolvedValue({
        providerPaymentId: 'pi_123',
        providerOrderId: 'order-1',
        state: 'paid',
        rawStatus: 'succeeded',
        amount: 2000,
        currency: 'cad',
      }),
    };
    useCase = new ProcessPaymentReconciliation(store, gateway, {
      generate: vi.fn().mockReturnValue('generated-id'),
      generateBatch: vi.fn(),
    });
  });

  it('commits order confirmation and its ledger in one persistence operation', async () => {
    expect(await useCase.execute({ triggeredAt })).toMatchObject({
      ordersConfirmed: 1,
      ordersSkipped: 0,
    });
    expect(store.savePaymentOutcome).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        status: OrderStatus.Confirmed,
        payment: expect.objectContaining({ status: PaymentStatus.Paid }),
      }),
      expect.objectContaining({
        status: OrderStatus.Placed,
        payment: expect.objectContaining({ status: PaymentStatus.Initiated }),
      }),
      expect.objectContaining({
        orderId: 'order-1',
        providerPaymentId: 'pi_123',
        providerEventId: 'reconciliation:pi_123:PAID:2000:CAD',
        status: PaymentStatus.Paid,
      })
    );
  });

  it.each([
    { providerOrderId: 'other' },
    { providerOrderId: undefined },
    { providerPaymentId: 'pi_unrelated' },
    { providerOrderId: 'other', state: 'processing' as const },
    { providerOrderId: 'other', state: 'cancelled' as const, cancellationSafe: true },
    { state: 'cancelled' as const, cancellationSafe: false },
    { state: 'cancelled' as const, cancellationSafe: true, amount: 10 },
    { state: 'pending' as const, cancellationSafe: false },
  ])('holds inconsistent provider evidence %j without recording a receipt', async (change) => {
    vi.mocked(gateway.lookupPaymentStatus).mockResolvedValue({
      providerPaymentId: 'pi_123',
      providerOrderId: 'order-1',
      state: 'paid',
      rawStatus: 'succeeded',
      amount: 2000,
      currency: 'cad',
      ...change,
    });
    expect(await useCase.execute({ triggeredAt })).toMatchObject({
      ordersFlagged: 1,
      ordersConfirmed: 0,
      paymentStatusesUpdated: 0,
    });
    expect(store.holdUnverifiedPayment).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ id: 'order-1' })
    );
    expect(store.savePaymentOutcome).not.toHaveBeenCalled();
  });

  it('does not overwrite a racing payment or stop the next order on an identity conflict', async () => {
    const first = OrderModel.fromData({ ...createOrder().toData(), id: 'other' });
    vi.mocked(store.findOrdersNeedingReconciliation).mockResolvedValueOnce([first, createOrder()]);
    vi.mocked(store.holdUnverifiedPayment).mockResolvedValueOnce('conflict');
    expect(await useCase.execute({ triggeredAt })).toMatchObject({
      ordersFlagged: 0,
      ordersSkipped: 1,
      ordersConfirmed: 1,
    });
    expect(store.holdUnverifiedPayment).toHaveBeenCalledExactlyOnceWith(first);
    expect(store.savePaymentOutcome).toHaveBeenCalledOnce();
  });

  it('isolates per-order diagnostics from payment decisions and aggregate retries', async () => {
    const report = vi.fn(() => {
      throw new Error('reporting unavailable');
    });
    vi.mocked(store.savePaymentOutcome).mockRejectedValueOnce(new Error('ledger offline'));
    await expect(useCase.execute({ triggeredAt }, report)).rejects.toThrow('ledger offline');
    expect(await useCase.execute({ triggeredAt }, report)).toMatchObject({ ordersConfirmed: 1 });
    vi.mocked(store.savePaymentOutcome).mockResolvedValue('conflict');
    expect(await useCase.execute({ triggeredAt }, report)).toMatchObject({ ordersSkipped: 1 });
    expect(report.mock.calls).toEqual([
      ['order-1', 'error'],
      ['order-1', 'confirmed'],
      ['order-1', 'skipped'],
    ]);
  });

  it('retries an aborted outcome with the same observation key', async () => {
    vi.mocked(store.savePaymentOutcome).mockRejectedValueOnce(
      new Error('ledger transaction failed')
    );
    await expect(useCase.execute({ triggeredAt })).rejects.toThrow('ledger transaction failed');
    expect(await useCase.execute({ triggeredAt })).toMatchObject({ ordersConfirmed: 1 });
    const calls = vi.mocked(store.savePaymentOutcome).mock.calls;
    expect(calls[0]?.[2].providerEventId).toBe(calls[1]?.[2].providerEventId);
    expect(calls[1]?.[1].payment.status).toBe(PaymentStatus.Initiated);
  });

  it('does not report confirmation when a concurrent payment transition wins', async () => {
    vi.mocked(store.savePaymentOutcome).mockResolvedValue('conflict');
    expect(await useCase.execute({ triggeredAt })).toMatchObject({
      ordersConfirmed: 0,
      ordersSkipped: 1,
    });
  });

  it('continues after a capped batch of unresolved payments using a stable cursor', async () => {
    const waiting = Array.from({ length: 2 }, (_, index) =>
      OrderModel.fromData({ ...createOrder().toData(), id: `waiting-${index}` })
    );
    vi.mocked(store.findOrdersNeedingReconciliation)
      .mockResolvedValueOnce(waiting)
      .mockResolvedValueOnce([createOrder()]);
    for (const order of [...waiting, createOrder()]) {
      vi.mocked(gateway.lookupPaymentStatus).mockResolvedValueOnce({
        providerPaymentId: 'pi_123',
        providerOrderId: order.id,
        state: 'processing',
        rawStatus: 'processing',
      });
    }
    expect(await useCase.execute({ triggeredAt })).toMatchObject({ ordersEvaluated: 3 });
    const last = waiting[1];
    if (!last) throw new Error('Expected batch cursor');
    expect(store.findOrdersNeedingReconciliation).toHaveBeenNthCalledWith(2, {
      createdAt: last.createdAt,
      id: last.id,
    });
  });

  it('repairs an existing paid summary missing its ledger without changing fulfillment', async () => {
    const paid = createOrder().updatePayment({ status: PaymentStatus.Paid }).confirm();
    vi.mocked(store.findOrdersNeedingReconciliation).mockImplementation(async (after) =>
      after ? [] : [paid]
    );
    const result = await useCase.execute({ triggeredAt });
    expect(result).toMatchObject({ ordersConfirmed: 0, paymentStatusesUpdated: 1 });
    expect(store.savePaymentOutcome).toHaveBeenCalledWith(
      expect.objectContaining({ status: OrderStatus.Confirmed }),
      paid,
      expect.objectContaining({ status: PaymentStatus.Paid })
    );
  });

  it('preserves fulfillment state while updating an accepted order payment', async () => {
    vi.mocked(store.findOrdersNeedingReconciliation).mockImplementation(async (after) =>
      after ? [] : [createOrder().confirm().markProcessing()]
    );
    await useCase.execute({ triggeredAt });
    expect(store.savePaymentOutcome).toHaveBeenCalledWith(
      expect.objectContaining({ status: OrderStatus.Processing }),
      expect.objectContaining({ status: OrderStatus.Processing }),
      expect.anything()
    );
  });

  it('flags mismatched paid amounts without confirming fulfillment', async () => {
    vi.mocked(gateway.lookupPaymentStatus).mockResolvedValue({
      providerPaymentId: 'pi_123',
      providerOrderId: 'order-1',
      state: 'paid',
      rawStatus: 'succeeded',
      amount: 1500,
      currency: 'usd',
    });
    expect(await useCase.execute({ triggeredAt })).toMatchObject({
      ordersConfirmed: 0,
      ordersFlagged: 1,
    });
    expect(store.savePaymentOutcome).toHaveBeenCalledWith(
      expect.objectContaining({
        status: OrderStatus.Placed,
        payment: expect.objectContaining({ status: PaymentStatus.ReviewRequired }),
        notes: [
          expect.objectContaining({ note: expect.stringContaining('Manual review required') }),
        ],
      }),
      expect.anything(),
      expect.objectContaining({
        status: PaymentStatus.ReviewRequired,
        amount: { amount: 1500n, currency: 'USD' },
      })
    );
  });

  it('never substitutes the order total for an incomplete success receipt', async () => {
    vi.mocked(gateway.lookupPaymentStatus).mockResolvedValue({
      providerPaymentId: 'pi_123',
      providerOrderId: 'order-1',
      state: 'paid',
      rawStatus: 'succeeded',
      currency: 'cad',
    });
    await expect(useCase.execute({ triggeredAt })).rejects.toThrow('invalid payment receipt');
    expect(store.savePaymentOutcome).not.toHaveBeenCalled();
  });

  it('keeps a review hold on stale provider state, then accepts a matching receipt', async () => {
    const held = createOrder().updatePayment({ status: PaymentStatus.ReviewRequired });
    vi.mocked(store.findOrdersNeedingReconciliation).mockImplementation(async (after) =>
      after ? [] : [held]
    );
    vi.mocked(gateway.lookupPaymentStatus).mockResolvedValueOnce({
      providerPaymentId: 'pi_123',
      providerOrderId: 'order-1',
      state: 'cancelled',
      rawStatus: 'canceled',
    });
    expect(await useCase.execute({ triggeredAt })).toMatchObject({ ordersSkipped: 1 });
    expect(store.savePaymentOutcome).not.toHaveBeenCalled();
    expect(await useCase.execute({ triggeredAt })).toMatchObject({ ordersConfirmed: 1 });
    expect(store.savePaymentOutcome).toHaveBeenCalledWith(
      expect.objectContaining({ status: OrderStatus.Confirmed }),
      held,
      expect.objectContaining({
        status: PaymentStatus.Paid,
        amount: { amount: 2000n, currency: 'CAD' },
      })
    );
  });

  it('keeps retryable payment-method failures eligible rather than recording terminal failure', async () => {
    vi.mocked(gateway.lookupPaymentStatus).mockResolvedValue({
      providerPaymentId: 'pi_123',
      providerOrderId: 'order-1',
      state: 'pending',
      cancellationSafe: true,
      amount: 2000,
      currency: 'cad',
      rawStatus: 'requires_payment_method',
    });
    expect(await useCase.execute({ triggeredAt })).toMatchObject({ paymentStatusesUpdated: 1 });
    expect(store.savePaymentOutcome).toHaveBeenCalledWith(
      expect.objectContaining({
        payment: expect.objectContaining({ status: PaymentStatus.Pending }),
      }),
      expect.anything(),
      expect.objectContaining({ status: PaymentStatus.Pending })
    );
  });

  it.each([PaymentStatus.Processing, PaymentStatus.Failed])(
    'returns a retryable %s payment to pending without releasing stock',
    async (status) => {
      vi.mocked(store.findOrdersNeedingReconciliation).mockImplementation(async (after) =>
        after ? [] : [createOrder().updatePayment({ status })]
      );
      vi.mocked(gateway.lookupPaymentStatus).mockResolvedValue({
        providerPaymentId: 'pi_123',
        providerOrderId: 'order-1',
        state: 'pending',
        cancellationSafe: true,
        amount: 2000,
        currency: 'cad',
        rawStatus: 'requires_payment_method',
      });
      expect(await useCase.execute({ triggeredAt })).toMatchObject({ paymentStatusesUpdated: 1 });
      expect(store.savePaymentOutcome).toHaveBeenCalledWith(
        expect.objectContaining({
          status: OrderStatus.Placed,
          payment: expect.objectContaining({ status: PaymentStatus.Pending }),
        }),
        expect.objectContaining({ payment: expect.objectContaining({ status }) }),
        expect.objectContaining({ status: PaymentStatus.Pending })
      );
    }
  );

  it('processes healthy rows after an unavailable provider intent and reports a retryable failure', async () => {
    vi.mocked(store.findOrdersNeedingReconciliation).mockImplementation(async (after) =>
      after
        ? []
        : [OrderModel.fromData({ ...createOrder().toData(), id: 'unavailable' }), createOrder()]
    );
    vi.mocked(gateway.lookupPaymentStatus).mockRejectedValueOnce(new Error('No such intent'));
    await expect(useCase.execute({ triggeredAt })).rejects.toThrow(
      'Order unavailable: No such intent'
    );
    expect(gateway.lookupPaymentStatus).toHaveBeenCalledTimes(2);
    expect(store.savePaymentOutcome).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ id: 'order-1', status: OrderStatus.Confirmed }),
      expect.anything(),
      expect.anything()
    );
  });

  it.each(['processing', 'failed', 'cancelled'] as const)(
    'commits the %s ledger with its summary',
    async (state) => {
      vi.mocked(gateway.lookupPaymentStatus).mockResolvedValue({
        providerPaymentId: 'pi_123',
        providerOrderId: 'order-1',
        state,
        rawStatus: state,
        cancellationSafe: state === 'cancelled',
        amount: 2000,
        currency: 'cad',
      });
      await useCase.execute({ triggeredAt });
      const call = vi.mocked(store.savePaymentOutcome).mock.calls[0];
      if (!call) throw new Error('Expected an atomic payment outcome');
      const [updated, original, payment] = call;
      expect(updated.payment.status).toBe(payment.status);
      expect(original.payment.status).toBe(PaymentStatus.Initiated);
    }
  );
  it('stops a repeated page before processing the same receipt twice', async () => {
    vi.mocked(store.findOrdersNeedingReconciliation).mockResolvedValue([createOrder()]);
    await expect(useCase.execute({ triggeredAt })).rejects.toThrow('cursor did not advance');
    expect(gateway.lookupPaymentStatus).toHaveBeenCalledTimes(1);
  });
});
