import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  FulfillmentType,
  OrderModel,
  OrderStatus,
  PaymentMethod,
  PaymentStatus,
  type Order,
} from '@ecomsaas/domain';
import type {
  PaymentCancellationGateway,
  PaymentReconciliationGateway,
  StaleOrderCleanupStore,
} from '../../ports';
import { ProcessStaleOrderCleanup } from './ProcessStaleOrderCleanup';

function createOrder(overrides: Partial<Order> = {}): OrderModel {
  return OrderModel.fromData({
    id: 'order-1',
    storeId: 'store-1',
    userId: 'user-1',
    referenceId: 'ORD-0001',
    status: OrderStatus.Placed,
    items: [
      {
        id: 'item-1',
        productId: 'product-1',
        productName: 'Coffee Beans',
        quantity: 2,
        unitPrice: { amount: 1000n, currency: 'CAD' },
        subtotal: { amount: 2000n, currency: 'CAD' },
        total: { amount: 2000n, currency: 'CAD' },
        metadata: {},
      },
    ],
    subtotal: { amount: 2000n, currency: 'CAD' },
    total: { amount: 2000n, currency: 'CAD' },
    payment: {
      method: PaymentMethod.Cash,
      status: PaymentStatus.Pending,
      amount: { amount: 2000n, currency: 'CAD' },
    },
    fulfillment: {
      type: FulfillmentType.Delivery,
    },
    notes: [],
    metadata: {},
    createdAt: new Date('2026-04-10T00:00:00.000Z'),
    updatedAt: new Date('2026-04-10T00:00:00.000Z'),
    ...overrides,
  });
}

describe('ProcessStaleOrderCleanup', () => {
  let orderStore: StaleOrderCleanupStore;
  let useCase: ProcessStaleOrderCleanup;
  let gateway: PaymentReconciliationGateway & PaymentCancellationGateway;

  beforeEach(() => {
    orderStore = {
      findStaleOrders: vi.fn(),
      claimPaymentCancellation: vi.fn().mockResolvedValue(true),
      cancelOrder: vi.fn(),
    };

    gateway = { provider: 'stripe', lookupPaymentStatus: vi.fn(), cancelPayment: vi.fn() };
    useCase = new ProcessStaleOrderCleanup(orderStore, gateway);
  });

  it('cancels stale placed orders and counts released units', async () => {
    vi.mocked(orderStore.findStaleOrders).mockResolvedValue([
      createOrder(),
      createOrder({
        id: 'order-2',
        referenceId: 'ORD-0002',
        items: [
          {
            id: 'item-2',
            productId: 'product-2',
            productName: 'Green Tea',
            quantity: 3,
            unitPrice: { amount: 500n, currency: 'CAD' },
            subtotal: { amount: 1500n, currency: 'CAD' },
            total: { amount: 1500n, currency: 'CAD' },
            metadata: {},
          },
        ],
      }),
    ]);
    vi.mocked(orderStore.cancelOrder)
      .mockResolvedValueOnce({ status: 'cancelled', unitsReleased: 2 })
      .mockResolvedValueOnce({ status: 'cancelled', unitsReleased: 3 });

    const result = await useCase.execute({
      triggeredAt: '2026-04-15T03:00:00.000Z',
      maxAgeHours: 72,
    });

    expect(orderStore.findStaleOrders).toHaveBeenCalledWith({
      placedBefore: new Date('2026-04-12T03:00:00.000Z'),
    });
    expect(orderStore.cancelOrder).toHaveBeenCalledTimes(2);
    expect(result).toEqual({
      ordersEvaluated: 2,
      ordersCancelled: 2,
      ordersSkipped: 0,
      unitsReleased: 5,
    });
  });

  it('counts only released reservations when an untracked order expires', async () => {
    vi.mocked(orderStore.findStaleOrders).mockResolvedValue([createOrder()]);
    vi.mocked(orderStore.cancelOrder).mockResolvedValue({ status: 'cancelled', unitsReleased: 0 });
    expect(
      await useCase.execute({ triggeredAt: '2026-04-15T03:00:00Z', maxAgeHours: 72 })
    ).toMatchObject({
      ordersCancelled: 1,
      unitsReleased: 0,
    });
  });

  it('reaches eligible orders beyond one thousand retained ambiguous orders', async () => {
    const retained = Array.from({ length: 1000 }, (_, index) =>
      createOrder({ id: `ambiguous-${index.toString().padStart(4, '0')}` }).updatePayment({
        method: PaymentMethod.Stripe,
      })
    );
    const eligible = createOrder({ id: 'cash-after-retained' });
    const orders = [...retained, eligible];
    vi.mocked(orderStore.findStaleOrders).mockImplementation(async ({ after }) =>
      orders.filter((order) => !after || order.id > after.id).slice(0, 100)
    );
    vi.mocked(orderStore.cancelOrder).mockResolvedValue({ status: 'cancelled', unitsReleased: 2 });

    expect(await useCase.execute({ triggeredAt: '2026-12-04T10:00:00Z', maxAgeHours: 24 })).toEqual(
      { ordersEvaluated: 1001, ordersCancelled: 1, ordersSkipped: 1000, unitsReleased: 2 }
    );
    expect(orderStore.findStaleOrders).toHaveBeenCalledTimes(11);
    expect(orderStore.findStaleOrders).toHaveBeenNthCalledWith(2, {
      placedBefore: new Date('2026-12-03T10:00:00Z'),
      after: { createdAt: new Date('2026-04-10T00:00:00.000Z'), id: 'ambiguous-0099' },
    });
  });

  it('continues by cursor when cancellation removes the previous full page', async () => {
    let remaining = Array.from({ length: 101 }, (_, index) =>
      createOrder({ id: `cash-${index.toString().padStart(4, '0')}` })
    );
    vi.mocked(orderStore.findStaleOrders).mockImplementation(async ({ after }) =>
      remaining.filter((order) => !after || order.id > after.id).slice(0, 100)
    );
    vi.mocked(orderStore.cancelOrder).mockImplementation(async (cancelled) => {
      remaining = remaining.filter((order) => order.id !== cancelled.id);
      return { status: 'cancelled', unitsReleased: 2 };
    });
    expect(
      await useCase.execute({ triggeredAt: '2026-12-04T10:00:00Z', maxAgeHours: 24 })
    ).toMatchObject({ ordersEvaluated: 101, ordersCancelled: 101, unitsReleased: 202 });
    expect(remaining).toEqual([]);
    expect(orderStore.findStaleOrders).toHaveBeenCalledTimes(2);
  });

  it('skips orders that can no longer be cancelled', async () => {
    vi.mocked(orderStore.findStaleOrders).mockResolvedValue([
      createOrder({
        id: 'order-2',
        referenceId: 'ORD-0002',
        status: OrderStatus.Completed,
      }),
    ]);

    const result = await useCase.execute({
      triggeredAt: '2026-04-15T03:00:00.000Z',
      maxAgeHours: 24,
    });

    expect(orderStore.cancelOrder).not.toHaveBeenCalled();
    expect(result).toEqual({
      ordersEvaluated: 1,
      ordersCancelled: 0,
      ordersSkipped: 1,
      unitsReleased: 0,
    });
  });

  it('treats optimistic concurrency conflicts as skipped orders', async () => {
    vi.mocked(orderStore.findStaleOrders).mockResolvedValue([createOrder()]);
    vi.mocked(orderStore.cancelOrder).mockResolvedValue({ status: 'conflict' });

    const result = await useCase.execute({
      triggeredAt: '2026-04-15T03:00:00.000Z',
      maxAgeHours: 24,
    });

    expect(result).toEqual({
      ordersEvaluated: 1,
      ordersCancelled: 0,
      ordersSkipped: 1,
      unitsReleased: 0,
    });
  });

  it.each(['paid', 'processing', 'unknown'] as const)(
    'never releases stock for a %s provider payment',
    async (state) => {
      const order = createOrder();
      vi.mocked(orderStore.findStaleOrders).mockResolvedValue([
        order.updatePayment({
          method: PaymentMethod.Stripe,
          provider: 'stripe',
          providerPaymentId: 'pi_live',
        }),
      ]);
      vi.mocked(gateway.lookupPaymentStatus).mockResolvedValue({
        providerPaymentId: 'pi_live',
        state,
        rawStatus: state,
      });
      expect(
        await useCase.execute({ triggeredAt: '2026-12-04T10:00:00Z', maxAgeHours: 24 })
      ).toMatchObject({
        ordersCancelled: 0,
        ordersSkipped: 1,
        unitsReleased: 0,
      });
      expect(orderStore.cancelOrder).not.toHaveBeenCalled();
      expect(gateway.cancelPayment).not.toHaveBeenCalled();
    }
  );

  const evidence = {
    cancellationSafe: true,
    providerOrderId: 'order-1',
    amount: 2000,
    currency: 'cad',
  };

  it.each([
    { providerOrderId: undefined },
    { providerOrderId: 'other' },
    { cancellationSafe: false },
    { amount: 1 },
    { currency: 'usd' },
    { providerPaymentId: 'pi_other' },
  ])('keeps the reservation if cleanup sees inconsistent evidence %j', async (change) => {
    const order = createOrder().updatePayment({
      method: PaymentMethod.Stripe,
      provider: 'stripe',
      providerPaymentId: 'pi_original',
    });
    vi.mocked(orderStore.findStaleOrders).mockResolvedValue([order]);
    const intent = { ...evidence, providerPaymentId: 'pi_original' };
    const cancelled = { ...intent, state: 'cancelled' as const, rawStatus: 'canceled', ...change };
    vi.mocked(gateway.lookupPaymentStatus)
      .mockResolvedValueOnce(cancelled)
      .mockResolvedValueOnce({ ...intent, state: 'pending', rawStatus: 'requires_payment_method' });
    vi.mocked(gateway.cancelPayment).mockResolvedValue(cancelled);
    const input = { triggeredAt: '2026-12-04T10:00:00Z', maxAgeHours: 24 };
    expect(await useCase.execute(input)).toMatchObject({ ordersSkipped: 1 });
    expect(orderStore.claimPaymentCancellation).not.toHaveBeenCalled();
    expect(await useCase.execute(input)).toMatchObject({ ordersSkipped: 1 });
    expect(gateway.cancelPayment).toHaveBeenCalledOnce();
    expect(orderStore.cancelOrder).not.toHaveBeenCalled();
  });

  it('requires provider cancellation before committing release and safely retries a DB failure', async () => {
    const order = createOrder().updatePayment({
      method: PaymentMethod.Stripe,
      provider: 'stripe',
      providerPaymentId: 'pi_live',
    });
    vi.mocked(orderStore.findStaleOrders).mockResolvedValue([order]);
    vi.mocked(gateway.lookupPaymentStatus)
      .mockResolvedValueOnce({
        providerPaymentId: 'pi_live',
        state: 'pending',
        rawStatus: 'requires_payment_method',
        ...evidence,
      })
      .mockResolvedValue({
        providerPaymentId: 'pi_live',
        state: 'cancelled',
        rawStatus: 'canceled',
        ...evidence,
      });
    vi.mocked(gateway.cancelPayment).mockResolvedValue({
      providerPaymentId: 'pi_live',
      state: 'cancelled',
      rawStatus: 'canceled',
      ...evidence,
    });
    vi.mocked(orderStore.cancelOrder)
      .mockRejectedValueOnce(new Error('DB unavailable'))
      .mockResolvedValue({ status: 'cancelled', unitsReleased: 2 });
    const input = { triggeredAt: '2026-12-04T10:00:00Z', maxAgeHours: 24 };
    await expect(useCase.execute(input)).rejects.toThrow('DB unavailable');
    expect(gateway.cancelPayment).toHaveBeenCalledTimes(1);
    expect(await useCase.execute(input)).toMatchObject({ ordersCancelled: 1, unitsReleased: 2 });
    expect(gateway.cancelPayment).toHaveBeenCalledTimes(1);
    expect(orderStore.cancelOrder).toHaveBeenLastCalledWith(order);
  });

  it('fails closed when provider cancellation races a payment success', async () => {
    vi.mocked(orderStore.findStaleOrders).mockResolvedValue([
      createOrder().updatePayment({
        method: PaymentMethod.Stripe,
        provider: 'stripe',
        providerPaymentId: 'pi_live',
      }),
    ]);
    vi.mocked(gateway.lookupPaymentStatus).mockResolvedValue({
      providerPaymentId: 'pi_live',
      state: 'pending',
      rawStatus: 'requires_payment_method',
      ...evidence,
    });
    vi.mocked(gateway.cancelPayment).mockRejectedValue(new Error('intent already succeeded'));
    await expect(
      useCase.execute({ triggeredAt: '2026-12-04T10:00:00Z', maxAgeHours: 24 })
    ).rejects.toThrow('intent already succeeded');
    expect(orderStore.cancelOrder).not.toHaveBeenCalled();
  });

  it('holds paid mismatch orders and unresolved electronic payment setup for manual review', async () => {
    vi.mocked(orderStore.findStaleOrders).mockResolvedValue([
      createOrder().updatePayment({ status: PaymentStatus.Paid }),
      createOrder().updatePayment({ method: PaymentMethod.Stripe }),
    ]);
    expect(
      await useCase.execute({ triggeredAt: '2026-12-04T10:00:00Z', maxAgeHours: 24 })
    ).toMatchObject({ ordersSkipped: 2 });
    expect(orderStore.cancelOrder).not.toHaveBeenCalled();
  });

  it('cancels a formerly processing intent after the provider returns to pending', async () => {
    vi.mocked(orderStore.findStaleOrders).mockResolvedValue([
      createOrder().updatePayment({
        method: PaymentMethod.Stripe,
        provider: 'stripe',
        providerPaymentId: 'pi_retry',
        status: PaymentStatus.Processing,
      }),
    ]);
    vi.mocked(gateway.lookupPaymentStatus).mockResolvedValue({
      providerPaymentId: 'pi_retry',
      state: 'pending',
      rawStatus: 'requires_payment_method',
      ...evidence,
    });
    vi.mocked(gateway.cancelPayment).mockResolvedValue({
      providerPaymentId: 'pi_retry',
      state: 'cancelled',
      rawStatus: 'canceled',
      ...evidence,
    });
    vi.mocked(orderStore.cancelOrder).mockResolvedValue({ status: 'cancelled', unitsReleased: 2 });
    expect(
      await useCase.execute({ triggeredAt: '2026-12-04T10:00:00Z', maxAgeHours: 24 })
    ).toMatchObject({ ordersCancelled: 1, unitsReleased: 2 });
    expect(gateway.cancelPayment).toHaveBeenCalledWith('pi_retry');
  });

  it('expires direct electronic orders with explicit never-started setup while holding ambiguous checkout attempts', async () => {
    vi.mocked(orderStore.findStaleOrders).mockResolvedValue([
      createOrder({ metadata: { paymentSetup: 'not_started' } }).updatePayment({
        method: PaymentMethod.Stripe,
      }),
      createOrder({ metadata: { paymentSetup: 'started' } }).updatePayment({
        method: PaymentMethod.Stripe,
      }),
    ]);
    vi.mocked(orderStore.cancelOrder).mockResolvedValue({ status: 'cancelled', unitsReleased: 2 });
    expect(
      await useCase.execute({ triggeredAt: '2026-12-04T10:00:00Z', maxAgeHours: 24 })
    ).toMatchObject({ ordersCancelled: 1, ordersSkipped: 1 });
    expect(orderStore.cancelOrder).toHaveBeenCalledTimes(1);
    expect(gateway.lookupPaymentStatus).not.toHaveBeenCalled();
  });

  it('leaves the provider untouched when confirmation wins the cleanup claim', async () => {
    const order = createOrder().updatePayment({
      method: PaymentMethod.Stripe,
      provider: 'stripe',
      providerPaymentId: 'pi_race',
    });
    vi.mocked(orderStore.findStaleOrders).mockResolvedValue([
      order,
      createOrder({ metadata: { paymentSetup: 'started' } }),
    ]);
    vi.mocked(gateway.lookupPaymentStatus).mockResolvedValue({
      providerPaymentId: 'pi_race',
      state: 'pending',
      rawStatus: 'requires_payment_method',
      ...evidence,
    });
    vi.mocked(orderStore.claimPaymentCancellation).mockResolvedValue(false);
    expect(
      await useCase.execute({ triggeredAt: '2026-12-04T10:00:00Z', maxAgeHours: 24 })
    ).toMatchObject({ ordersSkipped: 2 });
    expect(gateway.cancelPayment).not.toHaveBeenCalled();
    expect(orderStore.cancelOrder).not.toHaveBeenCalled();
  });

  it('processes independent orders before retrying an unavailable provider intent', async () => {
    vi.mocked(orderStore.findStaleOrders).mockResolvedValue([
      createOrder({ id: 'unavailable' }).updatePayment({
        method: PaymentMethod.Stripe,
        provider: 'stripe',
        providerPaymentId: 'pi_missing',
      }),
      createOrder(),
    ]);
    vi.mocked(gateway.lookupPaymentStatus).mockRejectedValue(new Error('No such intent'));
    vi.mocked(orderStore.cancelOrder).mockResolvedValue({ status: 'cancelled', unitsReleased: 2 });
    await expect(
      useCase.execute({ triggeredAt: '2026-12-04T10:00:00Z', maxAgeHours: 24 })
    ).rejects.toThrow('Order unavailable: No such intent');
    expect(orderStore.cancelOrder).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ id: 'order-1', status: OrderStatus.Placed })
    );
  });
});
