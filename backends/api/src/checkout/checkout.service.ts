import { BadRequestException, NotFoundException, Inject, Injectable, Logger } from '@nestjs/common';
import {
  PlaceOrder,
  ConfirmOrder,
  HandlePaymentEvent,
  CancelCheckout,
  RecoverCheckout,
  StartCheckout,
} from '@ecomsaas/application/use-cases';
import type {
  IdGenerator,
  OrderRepository,
  CheckoutConflictStore,
  PaymentGateway,
  CheckoutCancellationGateway,
  CheckoutCancellationStore,
  CheckoutShippingStore,
  ShippingDetails,
  PaymentRepository,
  WebhookEventLog,
} from '@ecomsaas/application/ports';
import type {
  CheckoutCancellationRequest,
  CheckoutCancellationResponse,
  CheckoutAttemptResponse,
  CheckoutRecoveryRequest,
  CheckoutRecoveryResponse,
  CheckoutSessionResponse,
  CreateCheckoutSessionRequest,
} from '@ecomsaas/contracts';
import { FulfillmentType, PaymentMethod } from '@ecomsaas/domain';
import { createHash } from 'node:crypto';

import type { AuthUser } from '../auth/types/auth-user';
import { ORDER_REPOSITORY } from '../orders/order.tokens';
import { PAYMENT_GATEWAY, WEBHOOK_EVENT_LOG, PAYMENT_REPOSITORY } from './checkout.tokens';

function purchaseFingerprint(purchase: unknown) {
  return createHash('sha256').update(JSON.stringify(purchase)).digest('hex');
}

// JSONB does not preserve key order. Match the checkout schema's wire ordering.
function shippingFingerprint(
  items: { productId: string; quantity: number }[],
  { recipientName, address }: ShippingDetails
) {
  const { street, city, province, country, postalCode } = address;
  return purchaseFingerprint({
    items,
    payment: { method: PaymentMethod.Stripe },
    fulfillment: {
      type: FulfillmentType.Shipping,
      recipientName,
      address: { street, city, province, country, postalCode },
    },
  });
}

// Derive the same placement ID even when an earlier request lost its response.
function orderIdForAttempt(buyerId: string, storeId: string, attemptId: string) {
  const key = createHash('sha256')
    .update(JSON.stringify([buyerId, storeId.toLowerCase(), attemptId.toLowerCase()]))
    .digest('hex');
  return [
    key.slice(0, 8),
    key.slice(8, 12),
    '4' + key.slice(13, 16),
    'a' + key.slice(17, 20),
    key.slice(20, 32),
  ].join('-');
}
@Injectable()
export class CheckoutService {
  private readonly logger = new Logger(CheckoutService.name);

  constructor(
    @Inject(PlaceOrder) private readonly placeOrder: PlaceOrder,
    @Inject(ConfirmOrder) private readonly confirmOrder: ConfirmOrder,
    @Inject(ORDER_REPOSITORY)
    private readonly orderRepository: OrderRepository & CheckoutConflictStore,
    @Inject(PAYMENT_GATEWAY)
    private readonly paymentGateway: PaymentGateway & CheckoutCancellationGateway,
    @Inject(WEBHOOK_EVENT_LOG) private readonly webhookEventLog: WebhookEventLog,
    @Inject(PAYMENT_REPOSITORY)
    private readonly paymentRepository: PaymentRepository &
      CheckoutCancellationStore &
      CheckoutShippingStore,
    @Inject('CHECKOUT_IDS') private readonly idGen: IdGenerator
  ) {}

  cancel(
    body: CheckoutCancellationRequest,
    storeId: string,
    orderId: string,
    user: AuthUser
  ): Promise<CheckoutCancellationResponse> {
    return new CancelCheckout(this.paymentRepository, this.paymentGateway).execute({
      ...body,
      userId: user.id,
      storeId: storeId.toLowerCase(),
      orderId: orderId.toLowerCase(),
    });
  }

  async recover(
    body: CheckoutRecoveryRequest,
    storeId: string,
    orderId: string,
    user: AuthUser
  ): Promise<CheckoutRecoveryResponse> {
    return new RecoverCheckout(
      this.orderRepository,
      this.paymentGateway,
      this.paymentRepository,
      this.idGen,
      shippingFingerprint
    ).execute({
      ...body,
      userId: user.id,
      storeId: storeId.toLowerCase(),
      orderId: orderId.toLowerCase(),
    });
  }

  async findAttempt(
    storeId: string,
    attemptId: string,
    user: AuthUser
  ): Promise<CheckoutAttemptResponse> {
    storeId = storeId.toLowerCase();
    const placement = orderIdForAttempt(user.id, storeId, attemptId);
    const order = await this.orderRepository.findById(placement);
    const conflict = order.isErr()
      ? await this.orderRepository.findCheckoutConflict(placement, user.id, storeId)
      : undefined;
    const id = conflict ?? placement;
    const found = conflict ? await this.orderRepository.findById(conflict) : order;
    if (
      found.isErr() ||
      found.value.id !== id ||
      found.value.userId !== user.id ||
      found.value.storeId !== storeId ||
      found.value.metadata.paymentSetup !== 'started'
    )
      throw new NotFoundException('Checkout attempt not found');
    return conflict ? { conflictOrderId: id } : { orderId: id };
  }

  /**
   * Create one order and Stripe PaymentIntent for a single store.
   */
  async createCheckoutSession(
    body: CreateCheckoutSessionRequest,
    storeId: string,
    user: AuthUser,
    resumeOrderId?: string
  ): Promise<CheckoutSessionResponse> {
    if (body.payment.method !== PaymentMethod.Stripe) {
      throw new BadRequestException('Stripe checkout requires the STRIPE payment method');
    }
    const { attemptId, ...purchase } = body;
    storeId = storeId.toLowerCase();
    const checkoutId = orderIdForAttempt(user.id, storeId, attemptId);
    const fingerprint = purchaseFingerprint(purchase);
    const session = await new StartCheckout(
      this.placeOrder,
      this.orderRepository,
      this.paymentGateway,
      this.paymentRepository
    ).execute({
      checkoutId,
      resumeOrderId,
      fingerprint,
      storeId,
      userId: user.id,
      items: body.items,
      paymentMethod: body.payment.method,
      metadata: body.metadata,
      notes: body.notes,
      fulfillment: {
        ...body.fulfillment,
        scheduledFor: body.fulfillment.scheduledFor
          ? new Date(body.fulfillment.scheduledFor)
          : undefined,
      },
    });
    return {
      ...session,
      clientSecret: (session.providerData as Record<string, unknown>).clientSecret as
        | string
        | undefined,
    };
  }

  /**
   * Handle provider webhook events using normalized PaymentEvent.
   */
  async handleWebhookEvent(payload: Uint8Array, signature: string): Promise<void> {
    const event = this.paymentGateway.parseWebhookEvent(payload, signature);

    await new HandlePaymentEvent(
      this.confirmOrder,
      this.orderRepository,
      this.paymentRepository,
      this.webhookEventLog,
      this.idGen,
      this.logger
    ).execute(event);
  }
}
