import { describe, it, expect, vi, beforeEach } from 'vitest';
import { UpdateOrderStatus } from './UpdateOrderStatus';
import { ConfirmOrder } from './ConfirmOrder';
import {
  OrderModel,
  NotFoundError,
  OrderStatus,
  PaymentMethod,
  PaymentStatus,
  ok,
  err,
} from '@ecomsaas/domain';
import type { OrderRepository, PaymentReconciliationStore } from '../../ports';

describe('ConfirmOrder Use Case', () => {
  let confirmOrder: ConfirmOrder;
  let mockOrderRepository: OrderRepository;
  const savePaymentOutcome = vi.fn<PaymentReconciliationStore['savePaymentOutcome']>();
  const event = {
    provider: 'stripe',
    providerEventId: 'evt_1',
    orderId: 'order-123',
    paymentIntentId: 'pi_test',
    amount: 2000,
    currency: 'usd',
  };

  const makeOrder = (overrides?: Record<string, unknown>) =>
    OrderModel.create({
      id: 'order-123',
      storeId: 'store-123',
      userId: 'user-789',
      referenceId: 'ORD-001',
      items: [
        {
          id: 'item-1',
          productId: 'prod-123',
          productName: 'Test Product',
          quantity: 2,
          unitPrice: { amount: 1000n, currency: 'USD' },
          subtotal: { amount: 2000n, currency: 'USD' },
          total: { amount: 2000n, currency: 'USD' },
        },
      ],
      payment: {
        method: PaymentMethod.Stripe,
        provider: 'stripe',
        providerPaymentId: 'pi_test',
        status: PaymentStatus.Pending,
        amount: { amount: 2000n, currency: 'USD' },
      },
      ...overrides,
    });

  beforeEach(() => {
    mockOrderRepository = {
      findById: vi.fn(),
      findByReferenceId: vi.fn(),
      findByStoreId: vi.fn(),
      findByUserId: vi.fn(),
      save: vi.fn(),
      delete: vi.fn(),
      generateReferenceId: vi.fn(),
    };

    savePaymentOutcome.mockReset().mockResolvedValue('saved');
    confirmOrder = new ConfirmOrder(
      mockOrderRepository,
      { savePaymentOutcome },
      { generate: vi.fn().mockReturnValue('generated-id'), generateBatch: vi.fn() }
    );
  });

  it('rejects late success after cancellation', async () => {
    vi.mocked(mockOrderRepository.findById).mockResolvedValue(ok(makeOrder().cancel()));
    const result = await confirmOrder.execute(event);
    expect(result.isErr()).toBe(true);
    if (result.isErr()) expect(result.error.message).toContain('manual review required');
    expect(savePaymentOutcome).not.toHaveBeenCalled();
  });

  it('validates payment identity even on paid-order replay', async () => {
    const paid = makeOrder().updatePayment({ status: PaymentStatus.Paid }).confirm();
    vi.mocked(mockOrderRepository.findById).mockResolvedValue(ok(paid));
    expect((await confirmOrder.execute({ ...event, paymentIntentId: 'pi_other' })).isErr()).toBe(
      true
    );
    expect((await confirmOrder.execute({ ...event, provider: 'other' })).isErr()).toBe(true);
    expect(savePaymentOutcome).not.toHaveBeenCalled();
  });

  it('atomically commits confirmation with a matching webhook receipt', async () => {
    const order = makeOrder();
    vi.mocked(mockOrderRepository.findById).mockResolvedValue(ok(order));
    const result = (await confirmOrder.execute(event)).unwrap();
    expect(result.status).toBe(OrderStatus.Confirmed);
    expect(result.payment.status).toBe(PaymentStatus.Paid);
    expect(savePaymentOutcome).toHaveBeenCalledExactlyOnceWith(
      result,
      order,
      expect.objectContaining({
        orderId: order.id,
        storeId: order.storeId,
        provider: 'stripe',
        providerEventId: 'evt_1',
        providerPaymentId: 'pi_test',
        status: PaymentStatus.Paid,
        amount: { amount: 2000n, currency: 'USD' },
      })
    );
    expect(mockOrderRepository.save).not.toHaveBeenCalled();
  });

  it.each([
    [1500, 'usd'],
    [2500, 'usd'],
    [2000, 'eur'],
  ] as const)(
    'records %i %s for review and blocks vendor confirmation',
    async (amount, currency) => {
      const order = makeOrder();
      vi.mocked(mockOrderRepository.findById).mockResolvedValue(ok(order));
      const held = (await confirmOrder.execute({ ...event, amount, currency })).unwrap();
      expect(held.status).toBe(OrderStatus.Placed);
      expect(held.payment.status).toBe(PaymentStatus.ReviewRequired);
      expect(savePaymentOutcome).toHaveBeenCalledWith(
        held,
        order,
        expect.objectContaining({
          status: PaymentStatus.ReviewRequired,
          amount: { amount: BigInt(amount), currency: currency.toUpperCase() },
        })
      );
      vi.mocked(mockOrderRepository.findById).mockResolvedValue(ok(held));
      const transition = await new UpdateOrderStatus(mockOrderRepository).execute({
        orderId: held.id,
        status: OrderStatus.Confirmed,
      });
      expect(transition.isErr()).toBe(true);
      expect(mockOrderRepository.save).not.toHaveBeenCalled();
    }
  );

  it('only links a missing intent to an unresolved checkout', async () => {
    const unlinked = makeOrder({ metadata: { paymentSetup: 'started' } }).updatePayment({
      provider: undefined,
      providerPaymentId: undefined,
    });
    vi.mocked(mockOrderRepository.findById)
      .mockResolvedValueOnce(
        ok(OrderModel.fromData({ ...unlinked.toData(), metadata: { paymentSetup: 'not_started' } }))
      )
      .mockResolvedValueOnce(ok(unlinked));
    expect((await confirmOrder.execute(event)).isErr()).toBe(true);
    const recovered = (await confirmOrder.execute(event)).unwrap();
    expect(recovered.payment.providerPaymentId).toBe('pi_test');
    expect(savePaymentOutcome).toHaveBeenCalledTimes(1);
  });

  it('uses the same receipt identity for an already confirmed order', async () => {
    const paid = makeOrder().updatePayment({ status: PaymentStatus.Paid }).confirm();
    vi.mocked(mockOrderRepository.findById).mockResolvedValue(ok(paid));
    const replay = (await confirmOrder.execute(event)).unwrap();
    expect(replay.status).toBe(OrderStatus.Confirmed);
    expect(savePaymentOutcome).toHaveBeenCalledWith(
      replay,
      paid,
      expect.objectContaining({ providerEventId: 'evt_1' })
    );
    expect(mockOrderRepository.save).not.toHaveBeenCalled();
  });

  it('returns a conflict when the current order changed under the receipt', async () => {
    vi.mocked(mockOrderRepository.findById).mockResolvedValue(ok(makeOrder()));
    savePaymentOutcome.mockResolvedValueOnce('conflict');
    expect((await confirmOrder.execute(event)).isErr()).toBe(true);
  });

  it('returns an error when order not found', async () => {
    vi.mocked(mockOrderRepository.findById).mockResolvedValue(
      err(new NotFoundError('Order', event.orderId))
    );
    const result = await confirmOrder.execute(event);
    if (result.isErr()) expect(result.error).toBeInstanceOf(NotFoundError);
    expect(result.isErr()).toBe(true);
    expect(savePaymentOutcome).not.toHaveBeenCalled();
  });
});
