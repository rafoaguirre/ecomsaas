import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ValidationError,
  ConcurrencyError,
  FulfillmentType,
  PaymentMethod,
  PaymentStatus,
  err,
  ok,
} from '@ecomsaas/domain';
import type { CreateCheckoutSessionRequest } from '@ecomsaas/contracts';
import type { AuthUser } from '../auth/types/auth-user';
import type {
  OrderRepository,
  CheckoutConflictStore,
  PaymentGateway,
  CheckoutCancellationGateway,
  CheckoutCancellationStore,
  CheckoutShippingStore,
  PaymentRepository,
  WebhookEventLog,
} from '@ecomsaas/application/ports';
import type { PlaceOrder, ConfirmOrder } from '@ecomsaas/application/use-cases';
import { CheckoutService } from './checkout.service';

describe('CheckoutService', () => {
  let placeOrder: PlaceOrder;
  let confirmOrder: ConfirmOrder;
  let orderRepository: OrderRepository & CheckoutConflictStore;
  let paymentGateway: PaymentGateway & CheckoutCancellationGateway;
  let webhookEventLog: WebhookEventLog;
  let paymentRepository: PaymentRepository & CheckoutCancellationStore & CheckoutShippingStore;
  let service: CheckoutService;

  beforeEach(() => {
    placeOrder = { execute: vi.fn() } as unknown as PlaceOrder;
    confirmOrder = { execute: vi.fn() } as unknown as ConfirmOrder;
    orderRepository = {
      findById: vi.fn(),
      findCheckoutConflict: vi.fn(),
      recordShippingConflict: vi.fn(),
      findByReferenceId: vi.fn(),
      findByStoreId: vi.fn(),
      findByUserId: vi.fn(),
      save: vi.fn(),
      delete: vi.fn(),
    } as unknown as OrderRepository & CheckoutConflictStore;
    paymentGateway = {
      provider: 'stripe',
      inspectCancellation: vi.fn(),
      cancelUnpaidIntent: vi.fn(),
      readPaymentIntent: vi.fn(),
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
      cancellationStep: vi.fn(),
      correctShipping: vi.fn(),
      checkCheckoutPayment: vi.fn().mockResolvedValue('ready'),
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

  it('preserves the stock error unless a competing reservation actually owns the last units', async () => {
    const body = {
      attemptId: 'attempt',
      items: [{ productId: 'tea', quantity: 1 }],
      payment: { method: PaymentMethod.Stripe },
      fulfillment: { type: FulfillmentType.Shipping },
    };
    const unavailable = new ValidationError('Insufficient stock');
    vi.mocked(orderRepository.findById).mockResolvedValue(err(new Error('missing')) as never);
    vi.mocked(placeOrder.execute).mockResolvedValue(err(unavailable));
    const check = vi
      .mocked(orderRepository.recordShippingConflict)
      .mockResolvedValueOnce(ok(undefined))
      .mockResolvedValueOnce(err(new ConcurrencyError('Open My Orders')));
    const start = () => service.createCheckoutSession(body, 'store', { id: 'buyer' } as AuthUser);
    await expect(start()).rejects.toBe(unavailable);
    await expect(start()).rejects.toThrow('Open My Orders');
    expect(check).toHaveBeenCalledWith(expect.any(String), 'buyer', 'store', body.items);
    expect(paymentGateway.createPaymentIntent).not.toHaveBeenCalled();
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
    vi.mocked(paymentRepository.checkCheckoutPayment).mockResolvedValue('busy');
    await expect(service.createCheckoutSession(body, 'store', user, first.orderId)).rejects.toThrow(
      'My Orders'
    );
    await expect(service.createCheckoutSession(body, 'store', user)).rejects.toThrow('My Orders');
    expect(paymentRepository.attachIntent).not.toHaveBeenCalled();
  });
  describe('authenticated order recovery', () => {
    const snapshot = {
      paymentIntentId: 'pi_original',
      amount: '2000',
      currency: 'USD',
      fingerprint: 'a'.repeat(64),
    };
    const recover = (mode: 'resume' | 'approve' = 'resume', buyer = 'buyer', store = 'store') =>
      service.recover({ ...snapshot, mode }, store, 'order', { id: buyer } as AuthUser);
    const reservation = () => ({
      id: 'order',
      storeId: 'store',
      userId: 'buyer',
      createdAt: new Date(),
      status: 'PLACED',
      metadata: { paymentSetup: 'started', fingerprint: snapshot.fingerprint },
      payment: {
        method: 'STRIPE',
        provider: 'stripe',
        providerPaymentId: snapshot.paymentIntentId,
        status: 'PENDING',
      },
      total: { amount: 2000n, currency: 'USD' as const },
    });
    function setup(order = reservation()) {
      vi.mocked(orderRepository.findById).mockResolvedValue(ok(order) as never);
      vi.mocked(paymentGateway.readPaymentIntent).mockResolvedValue({
        paymentIntentId: snapshot.paymentIntentId,
        amount: order.total,
        currency: 'USD',
        providerData: { clientSecret: 'fixture' },
      });
      vi.mocked(paymentRepository.checkCheckoutPayment).mockResolvedValue('ready');
    }

    describe('reviewed shipping correction', () => {
      const address = {
        street: '1 Sample Road',
        city: 'City',
        province: 'NS',
        country: 'CA',
        postalCode: 'A1A 1A1',
      };
      const original = { recipientName: 'Buyer', address };
      const next = { ...original, address: { ...address, city: 'New City' } };
      const items = [
        { productId: 'a', quantity: 1 },
        { productId: 'b', quantity: 2 },
      ];
      const hash = (details: typeof original) =>
        createHash('sha256')
          .update(
            JSON.stringify({
              items,
              payment: { method: 'STRIPE' },
              fulfillment: { type: 'SHIPPING', ...details },
            })
          )
          .digest('hex');
      const current = { ...snapshot, fingerprint: hash(original) };
      const save = (buyer = 'buyer') =>
        service.recover({ ...current, mode: 'shipping', ...next }, 'store', 'order', {
          id: buyer,
        } as AuthUser);
      beforeEach(() => {
        const order = {
          ...reservation(),
          items: [...items].reverse(),
          fulfillment: { type: 'SHIPPING', ...original },
          metadata: { paymentSetup: 'started', fingerprint: current.fingerprint },
        };
        setup(order);
        vi.mocked(paymentGateway.inspectCancellation).mockResolvedValue('unpaid');
        vi.mocked(paymentRepository.correctShipping).mockResolvedValue('updated');
      });
      it('rebuilds the fingerprint from persisted lines and never issues a payment capability', async () => {
        expect(await save()).toEqual({ kind: 'updated', fingerprint: hash(next) });
        const expected = { ...current, userId: 'buyer', storeId: 'store', orderId: 'order' };
        expect(paymentGateway.inspectCancellation).toHaveBeenCalledExactlyOnceWith(expected);
        expect(paymentRepository.correctShipping).toHaveBeenCalledExactlyOnceWith(
          expected,
          original,
          next,
          hash(next)
        );
        expect(paymentGateway.createPaymentIntent).not.toHaveBeenCalled();
        expect(paymentGateway.cancelUnpaidIntent).not.toHaveBeenCalled();
        expect(placeOrder.execute).not.toHaveBeenCalled();
      });
      it.each(['verify', 'review', 'cancelled'] as const)(
        'stops on provider state %s',
        async (state) => {
          vi.mocked(paymentGateway.inspectCancellation).mockResolvedValue(state);
          expect(await save()).toEqual({ kind: state === 'verify' ? 'verify' : 'review' });
          expect(paymentRepository.correctShipping).not.toHaveBeenCalled();
        }
      );
      it('rejects a different owner or changed contents before consulting the provider', async () => {
        await expect(save('other')).rejects.toThrow(/not found/i);
        const order = {
          ...reservation(),
          items: [],
          fulfillment: { type: 'SHIPPING', ...original },
          metadata: { paymentSetup: 'started', fingerprint: current.fingerprint },
        };
        setup(order);
        expect(await save()).toEqual({ kind: 'review' });
        expect(paymentGateway.inspectCancellation).not.toHaveBeenCalled();
      });
      it('respects an approval acquired while the provider read was outstanding', async () => {
        vi.mocked(paymentRepository.correctShipping).mockResolvedValue('busy');
        expect(await save()).toEqual({ kind: 'busy' });
      });
    });

    it('reads the original payment and returns no provider data on approval', async () => {
      setup();
      expect(await recover()).toMatchObject({
        kind: 'ready',
        session: {
          orderId: 'order',
          paymentIntentId: 'pi_original',
          providerData: { clientSecret: 'fixture' },
        },
      });
      expect(await recover('approve')).toEqual({ kind: 'approved', approvalId: 'test' });
      expect(paymentRepository.checkCheckoutPayment).toHaveBeenLastCalledWith(
        { ...snapshot, userId: 'buyer', storeId: 'store', orderId: 'order' },
        'test',
        undefined
      );
      expect(placeOrder.execute).not.toHaveBeenCalled();
      expect(paymentGateway.createPaymentIntent).not.toHaveBeenCalled();
      expect(paymentRepository.attachIntent).not.toHaveBeenCalled();
    });
    it('refuses foreign, missing and wrong-store orders before contacting the provider', async () => {
      setup();
      await expect(recover('resume', 'other')).rejects.toThrow(/not found/i);
      await expect(recover('approve', 'buyer', 'other')).rejects.toThrow(/not found/i);
      vi.mocked(orderRepository.findById).mockResolvedValue(err(new Error('missing')) as never);
      await expect(recover()).rejects.toThrow(/not found/i);
      expect(paymentGateway.readPaymentIntent).not.toHaveBeenCalled();
      expect(paymentRepository.checkCheckoutPayment).not.toHaveBeenCalled();
    });
    it.each([
      'expired',
      'paid',
      'missing intent',
      'other intent',
      'provider',
      'method',
      'currency',
      'total',
      'fingerprint',
      'cancelled',
      'processing',
      'underpaid',
    ])('withholds payment data for %s', async (reason) => {
      const order = reservation();
      switch (reason) {
        case 'expired':
          order.createdAt = new Date(Date.now() - 72 * 3600000);
          break;
        case 'paid':
          order.payment.status = 'PAID';
          break;
        case 'missing intent':
          order.payment.providerPaymentId = '';
          break;
        case 'other intent':
          order.payment.providerPaymentId = 'pi_other';
          break;
        case 'provider':
          order.payment.provider = 'different';
          break;
        case 'method':
          order.payment.method = 'CASH';
          break;
        case 'currency':
          Object.assign(order.total, { currency: 'CAD' });
          break;
        case 'total':
          order.total.amount = 1000n;
          break;
        case 'fingerprint':
          order.metadata.fingerprint = 'different';
          break;
        case 'cancelled':
          order.status = 'CANCELLED';
          break;
        case 'processing':
          order.payment.status = 'PROCESSING';
          break;
        case 'underpaid':
          order.payment.status = 'REVIEW_REQUIRED';
          break;
      }
      setup(order);
      expect(await recover('approve')).toEqual({
        kind: reason === 'paid' ? 'verify' : reason === 'expired' ? 'expired' : 'review',
      });
      expect(paymentGateway.readPaymentIntent).not.toHaveBeenCalled();
      expect(paymentRepository.checkCheckoutPayment).not.toHaveBeenCalled();
    });
    it('withholds secrets on an uncertain read or a competing approval', async () => {
      setup();
      vi.mocked(paymentGateway.readPaymentIntent).mockResolvedValueOnce(undefined);
      expect(await recover()).toEqual({ kind: 'review' });
      expect(paymentRepository.checkCheckoutPayment).not.toHaveBeenCalled();
      vi.mocked(paymentRepository.checkCheckoutPayment).mockResolvedValue('busy');
      expect(await recover()).toEqual({ kind: 'busy' });
      expect(await recover('approve')).toEqual({ kind: 'busy' });
    });
  });
});
