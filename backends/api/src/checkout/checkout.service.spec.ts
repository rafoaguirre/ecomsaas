import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FulfillmentType, PaymentMethod, PaymentStatus, err, ok } from '@ecomsaas/domain';
import type { CreateOrderRequest } from '@ecomsaas/contracts';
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
      constructWebhookEvent: vi.fn(),
      parseWebhookEvent: vi.fn(),
    };
    webhookEventLog = {
      isDuplicate: vi.fn(),
      record: vi.fn(),
    };
    paymentRepository = {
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
      paymentRepository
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
        payment: { method: PaymentMethod.Stripe, status: PaymentStatus.Paid },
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
        { payment: { method: PaymentMethod.Cash } } as CreateOrderRequest,
        'store-1',
        { id: 'user-1' } as AuthUser
      )
    ).rejects.toThrow('STRIPE payment method');
    expect(placeOrder.execute).not.toHaveBeenCalled();
    expect(paymentGateway.createPaymentIntent).not.toHaveBeenCalled();
  });

  it('marks provider setup before placement and overrides untrusted never-started metadata', async () => {
    vi.mocked(placeOrder.execute).mockResolvedValue(err(new Error('stop before provider call')));
    const request = {
      items: [],
      payment: { method: PaymentMethod.Stripe },
      fulfillment: { type: FulfillmentType.Delivery },
      metadata: { paymentSetup: 'not_started', source: 'test' },
    } as CreateOrderRequest;
    await expect(
      service.createCheckoutSession(request, 'store-1', { id: 'user-1' } as AuthUser)
    ).rejects.toThrow('stop before provider call');
    expect(placeOrder.execute).toHaveBeenCalledWith(
      expect.objectContaining({ metadata: { paymentSetup: 'started', source: 'test' } })
    );
    expect(paymentGateway.createPaymentIntent).not.toHaveBeenCalled();
  });

  it('keeps the placed order available for review after an ambiguous provider setup error', async () => {
    const order = { id: 'order-timeout', total: { amount: 2000n, currency: 'USD' } } as any;
    vi.mocked(placeOrder.execute).mockResolvedValue(ok(order));
    vi.mocked(paymentGateway.createPaymentIntent).mockRejectedValue(new Error('provider timeout'));
    const request = {
      items: [],
      payment: { method: PaymentMethod.Stripe },
      fulfillment: { type: FulfillmentType.Delivery },
    } as CreateOrderRequest;
    await expect(
      service.createCheckoutSession(request, 'store-1', { id: 'user-1' } as AuthUser)
    ).rejects.toThrow('provider timeout');
    expect(orderRepository.save).not.toHaveBeenCalled();
    expect(paymentGateway.cancelPaymentIntent).not.toHaveBeenCalled();
    expect(placeOrder.execute).toHaveBeenCalledWith(
      expect.objectContaining({ metadata: { paymentSetup: 'started' } })
    );
  });
});
