import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FulfillmentType, PaymentMethod, PaymentStatus, err, ok } from '@ecomsaas/domain';
import type { CreateCheckoutSessionRequest } from '@ecomsaas/contracts';
import type { AuthUser } from '../auth/types/auth-user';
import type {
  OrderRepository,
  PaymentGateway,
  PaymentRepository,
  WebhookEventLog,
} from '@ecomsaas/application/ports';
import type { PlaceOrder, ConfirmOrder } from '@ecomsaas/application/use-cases';
import { CheckoutService } from './checkout.service';

describe('CheckoutService', () => {
  let placeOrder: PlaceOrder;
  let confirmOrder: ConfirmOrder;
  let orderRepository: OrderRepository;
  let paymentGateway: PaymentGateway;
  let webhookEventLog: WebhookEventLog;
  let paymentRepository: PaymentRepository;
  let service: CheckoutService;

  beforeEach(() => {
    placeOrder = { execute: vi.fn() } as unknown as PlaceOrder;
    confirmOrder = { execute: vi.fn() } as unknown as ConfirmOrder;
    orderRepository = {
      findById: vi.fn(),
      findByReferenceId: vi.fn(),
      findByStoreId: vi.fn(),
      findByUserId: vi.fn(),
      save: vi.fn(),
      delete: vi.fn(),
    } as unknown as OrderRepository;
    paymentGateway = {
      provider: 'stripe',
      createPaymentIntent: vi.fn(),
      confirmPaymentIntent: vi.fn(),
      cancelPaymentIntent: vi.fn(),

      parseWebhookEvent: vi.fn(),
    };
    webhookEventLog = {
      isDuplicate: vi.fn(),
      record: vi.fn(),
    };
    paymentRepository = {
      attachIntent: vi.fn(),
      record: vi.fn(),
      findByOrderId: vi.fn(),
      updateStatus: vi.fn(),
    };

    service = new CheckoutService(
      placeOrder,
      confirmOrder,
      orderRepository,
      paymentGateway,
      webhookEventLog,
      paymentRepository,
      { generate: () => 'test', generateBatch: () => [] }
    );
  });

  it('returns success immediately for a duplicate webhook replay', async () => {
    vi.mocked(paymentGateway.parseWebhookEvent).mockReturnValue({
      kind: 'PaymentConfirmed',
      provider: 'stripe',
      providerEventId: 'evt_duplicate',
      providerPaymentId: 'pi_duplicate',
      orderId: 'order-1',
      amount: 1500,
      currency: 'usd',
    });
    vi.mocked(webhookEventLog.isDuplicate).mockResolvedValue(true);

    await expect(
      service.handleWebhookEvent(new Uint8Array([1, 2, 3]), 'signature')
    ).resolves.toBeUndefined();

    expect(webhookEventLog.isDuplicate).toHaveBeenCalledWith('stripe', 'evt_duplicate');
    expect(confirmOrder.execute).not.toHaveBeenCalled();
    expect(paymentRepository.record).not.toHaveBeenCalled();
    expect(webhookEventLog.record).not.toHaveBeenCalled();
  });

  it('records a confirmed payment and webhook event for a fresh webhook', async () => {
    vi.mocked(paymentGateway.parseWebhookEvent).mockReturnValue({
      kind: 'PaymentConfirmed',
      provider: 'stripe',
      providerEventId: 'evt_fresh',
      providerPaymentId: 'pi_fresh',
      orderId: 'order-2',
      amount: 2599,
      currency: 'usd',
    });
    vi.mocked(webhookEventLog.isDuplicate).mockResolvedValue(false);
    vi.mocked(confirmOrder.execute).mockResolvedValue(
      ok({
        id: 'order-2',
        storeId: 'store-1',
        payment: { method: PaymentMethod.Stripe, status: PaymentStatus.Paid },
      } as any)
    );
    await service.handleWebhookEvent(new Uint8Array([4, 5, 6]), 'signature');

    expect(confirmOrder.execute).toHaveBeenCalledWith({
      orderId: 'order-2',
      provider: 'stripe',
      providerEventId: 'evt_fresh',
      paymentIntentId: 'pi_fresh',
      amount: 2599,
      currency: 'usd',
    });
    expect(paymentRepository.record).not.toHaveBeenCalled();
    expect(webhookEventLog.record).toHaveBeenCalledWith('stripe', 'evt_fresh', 'PaymentConfirmed');
  });

  it.each(['PaymentConfirmed', 'PaymentFailed'] as const)(
    'retries %s ledger errors before recording webhook completion',
    async (kind) => {
      vi.mocked(paymentGateway.parseWebhookEvent).mockReturnValue({
        kind,
        provider: 'stripe',
        providerEventId: 'evt_retry',
        providerPaymentId: 'pi_retry',
        orderId: 'order-retry',
        amount: 2000,
        currency: 'usd',
        reason: 'declined',
      });
      vi.mocked(webhookEventLog.isDuplicate).mockResolvedValue(false);
      const order = {
        id: 'order-retry',
        storeId: 'store-1',
        total: { amount: 2000n, currency: 'USD' },
        payment: {
          method: PaymentMethod.Stripe,
          status: PaymentStatus.Pending,
          provider: 'stripe',
          providerPaymentId: 'pi_retry',
        },
      } as any;
      if (kind === 'PaymentConfirmed') {
        vi.mocked(confirmOrder.execute)
          .mockRejectedValueOnce(new Error('ledger unavailable'))
          .mockResolvedValueOnce(ok(order));
      } else {
        vi.mocked(orderRepository.findById).mockResolvedValue(ok(order));
        vi.mocked(paymentRepository.record)
          .mockResolvedValueOnce(err(new Error('ledger unavailable')))
          .mockResolvedValueOnce(ok({} as any));
      }
      await expect(service.handleWebhookEvent(new Uint8Array(), 'signature')).rejects.toThrow(
        'ledger unavailable'
      );
      expect(webhookEventLog.record).not.toHaveBeenCalled();
      await service.handleWebhookEvent(new Uint8Array(), 'signature');
      expect(
        kind === 'PaymentConfirmed' ? confirmOrder.execute : paymentRepository.record
      ).toHaveBeenCalledTimes(2);
      expect(webhookEventLog.record).toHaveBeenCalledExactlyOnceWith('stripe', 'evt_retry', kind);
    }
  );

  it('retries a confirmation conflict before acknowledging the event', async () => {
    vi.mocked(paymentGateway.parseWebhookEvent).mockReturnValue({
      kind: 'PaymentConfirmed',
      provider: 'stripe',
      providerEventId: 'evt_conflict',
      providerPaymentId: 'pi_retry',
      orderId: 'order-1',
      amount: 2000,
      currency: 'usd',
    });
    vi.mocked(webhookEventLog.isDuplicate).mockResolvedValue(false);
    vi.mocked(confirmOrder.execute).mockResolvedValue(err(new Error('concurrency conflict')));
    await expect(service.handleWebhookEvent(new Uint8Array(), 'signature')).rejects.toThrow(
      'concurrency conflict'
    );
    expect(webhookEventLog.record).not.toHaveBeenCalled();
  });

  it('rejects cash before reserving stock or contacting Stripe', async () => {
    await expect(
      service.createCheckoutSession(
        { payment: { method: PaymentMethod.Cash } } as CreateCheckoutSessionRequest,
        'store-1',
        { id: 'user-1' } as AuthUser
      )
    ).rejects.toThrow('STRIPE payment method');
    expect(placeOrder.execute).not.toHaveBeenCalled();
    expect(paymentGateway.createPaymentIntent).not.toHaveBeenCalled();
  });

  it('marks provider setup before placement and overrides untrusted never-started metadata', async () => {
    vi.mocked(orderRepository.findById).mockResolvedValue(err(new Error('missing')) as never);
    vi.mocked(placeOrder.execute).mockResolvedValue(err(new Error('stop before provider call')));
    const request = {
      attemptId: 'example',
      items: [],
      payment: { method: PaymentMethod.Stripe },
      fulfillment: { type: FulfillmentType.Delivery },
      metadata: { paymentSetup: 'not_started', source: 'test' },
    } as CreateCheckoutSessionRequest;
    await expect(
      service.createCheckoutSession(request, 'store-1', { id: 'user-1' } as AuthUser)
    ).rejects.toThrow('stop before provider call');
    expect(placeOrder.execute).toHaveBeenCalledWith(
      expect.objectContaining({
        metadata: expect.objectContaining({ paymentSetup: 'started', source: 'test' }),
      })
    );
    expect(paymentGateway.createPaymentIntent).not.toHaveBeenCalled();
  });

  it('keeps the placed order available for review after an ambiguous provider setup error', async () => {
    const order = { id: 'order-timeout', total: { amount: 2000n, currency: 'USD' } } as any;
    vi.mocked(orderRepository.findById).mockResolvedValue(err(new Error('missing')) as never);
    vi.mocked(placeOrder.execute).mockImplementation(async (input) =>
      ok({
        ...order,
        userId: input.userId,
        storeId: input.storeId,
        metadata: input.metadata,
        createdAt: new Date(),
        payment: { status: 'PENDING' },
        status: 'PLACED',
      })
    );
    vi.mocked(paymentGateway.createPaymentIntent).mockRejectedValue(new Error('provider timeout'));
    const request = {
      attemptId: 'example',
      items: [],
      payment: { method: PaymentMethod.Stripe },
      fulfillment: { type: FulfillmentType.Delivery },
    } as CreateCheckoutSessionRequest;
    await expect(
      service.createCheckoutSession(request, 'store-1', { id: 'user-1' } as AuthUser)
    ).rejects.toThrow('provider timeout');
    expect(orderRepository.save).not.toHaveBeenCalled();
    expect(paymentGateway.cancelPaymentIntent).not.toHaveBeenCalled();
    expect(placeOrder.execute).toHaveBeenCalledWith(
      expect.objectContaining({ metadata: expect.objectContaining({ paymentSetup: 'started' }) })
    );
  });

  it('resumes an attached intent and rejects edited input without placing another order', async () => {
    const body = {
      attemptId: 'example',
      items: [],
      payment: { method: PaymentMethod.Stripe },
      fulfillment: { type: FulfillmentType.Delivery },
    } as CreateCheckoutSessionRequest;
    const user = { id: 'buyer' } as AuthUser;
    const missing = err(new Error('missing')) as never;
    vi.mocked(orderRepository.findById).mockResolvedValueOnce(missing);
    vi.mocked(placeOrder.execute).mockImplementation(async (input) => {
      const order = {
        id: input.checkoutId,
        createdAt: new Date(),
        userId: input.userId,
        storeId: input.storeId,
        metadata: input.metadata,
        total: { amount: 100n, currency: 'CAD' },
        status: 'PLACED',
        payment: { status: PaymentStatus.Pending },
      } as any;
      vi.mocked(orderRepository.findById).mockResolvedValue(
        ok({
          ...order,
          payment: {
            ...order.payment,
            method: PaymentMethod.Stripe,
            provider: 'stripe',
            providerPaymentId: 'one',
          },
        })
      );
      return ok(order);
    });
    vi.mocked(paymentGateway.createPaymentIntent).mockResolvedValue({
      paymentIntentId: 'one',
      providerData: { clientSecret: 'example' },
      currency: 'CAD',
      amount: { currency: 'CAD', amount: 100n },
    });
    const first = await service.createCheckoutSession(body, 'store', user);
    const next = await service.createCheckoutSession(body, 'store', user);
    expect(first.orderId).toEqual(next.orderId);
    await expect(service.findAttempt('STORE', 'EXAMPLE', user)).resolves.toEqual({
      orderId: first.orderId,
    });
    for (const [store, buyer, attempt] of [
      ['other', 'buyer', 'example'],
      ['store', 'another', 'example'],
      ['store', 'buyer', 'other'],
    ] as const) {
      await expect(
        service.findAttempt(store, attempt, { id: buyer } as AuthUser)
      ).rejects.toMatchObject({ status: 404 });
    }
    expect(paymentGateway.createPaymentIntent).toHaveBeenCalledTimes(2);
    expect(paymentGateway.createPaymentIntent).toHaveBeenLastCalledWith(
      expect.objectContaining({ existingIntentId: 'one' })
    );
    await expect(
      service.createCheckoutSession({ ...body, notes: 'changed' }, 'store', user)
    ).rejects.toThrow('inputs changed');
    expect(placeOrder.execute).toHaveBeenCalledTimes(1);
    expect(orderRepository.save).not.toHaveBeenCalled();
    // Explicit resume must never enter the new-order / new-intent branch.
    vi.mocked(paymentRepository.attachIntent).mockClear();
    await expect(
      service.createCheckoutSession(body, 'store', user, first.orderId)
    ).resolves.toMatchObject({ orderId: first.orderId, paymentIntentId: 'one' });
    await expect(service.createCheckoutSession(body, 'store', user, 'another')).rejects.toThrow();
    await expect(
      service.createCheckoutSession(body, 'store', { id: 'another' } as AuthUser, first.orderId)
    ).rejects.toThrow();
    await expect(
      service.createCheckoutSession({ ...body, attemptId: 'changed' }, 'store', user, first.orderId)
    ).rejects.toThrow();
    vi.mocked(orderRepository.findById).mockResolvedValueOnce(missing);
    await expect(
      service.createCheckoutSession(body, 'store', user, first.orderId)
    ).rejects.toThrow();
    vi.mocked(orderRepository.findById).mockResolvedValueOnce(
      ok({
        id: first.orderId,
        payment: { method: PaymentMethod.Stripe, status: PaymentStatus.Pending },
      } as never)
    );
    await expect(
      service.createCheckoutSession(body, 'store', user, first.orderId)
    ).rejects.toThrow();
    expect(placeOrder.execute).toHaveBeenCalledTimes(1);
    expect(paymentGateway.createPaymentIntent).toHaveBeenCalledTimes(3);
    vi.mocked(paymentGateway.createPaymentIntent).mockResolvedValueOnce({
      paymentIntentId: 'other',
      providerData: {},
      currency: 'CAD',
      amount: { currency: 'CAD', amount: 100n },
    });
    await expect(service.createCheckoutSession(body, 'store', user, first.orderId)).rejects.toThrow(
      'original payment changed'
    );
    expect(paymentRepository.attachIntent).not.toHaveBeenCalled();
    expect(placeOrder.execute).toHaveBeenCalledTimes(1);
  });
});
