import { BadRequestException, Inject, Injectable, Logger } from '@nestjs/common';
import { PlaceOrder, ConfirmOrder } from '@ecomsaas/application/use-cases';
import type {
  OrderRepository,
  PaymentGateway,
  PaymentRepository,
  WebhookEventLog,
} from '@ecomsaas/application/ports';
import type { CheckoutSessionResponse, CreateOrderRequest } from '@ecomsaas/contracts';
import type { Payment, CurrencyCode } from '@ecomsaas/domain';
import { PaymentMethod, PaymentStatus } from '@ecomsaas/domain';
import { createIdGenerator } from '@ecomsaas/infrastructure/id-generator';
import type { AuthUser } from '../auth/types/auth-user';
import { ORDER_REPOSITORY } from '../orders/order.tokens';
import { PAYMENT_GATEWAY, WEBHOOK_EVENT_LOG, PAYMENT_REPOSITORY } from './checkout.tokens';

const idGen = createIdGenerator();

@Injectable()
export class CheckoutService {
  private readonly logger = new Logger(CheckoutService.name);

  constructor(
    @Inject(PlaceOrder) private readonly placeOrder: PlaceOrder,
    @Inject(ConfirmOrder) private readonly confirmOrder: ConfirmOrder,
    @Inject(ORDER_REPOSITORY) private readonly orderRepository: OrderRepository,
    @Inject(PAYMENT_GATEWAY) private readonly paymentGateway: PaymentGateway,
    @Inject(WEBHOOK_EVENT_LOG) private readonly webhookEventLog: WebhookEventLog,
    @Inject(PAYMENT_REPOSITORY) private readonly paymentRepository: PaymentRepository
  ) {}

  /**
   * Create one order and Stripe PaymentIntent for a single store.
   */
  async createCheckoutSession(
    body: CreateOrderRequest,
    storeId: string,
    user: AuthUser
  ): Promise<CheckoutSessionResponse> {
    if (body.payment.method !== PaymentMethod.Stripe) {
      throw new BadRequestException('Stripe checkout requires the STRIPE payment method');
    }
    // 1. Place the order via the use case
    const orderResult = await this.placeOrder.execute({
      storeId,
      userId: user.id,
      items: body.items,
      paymentMethod: body.payment.method,
      fulfillment: {
        ...body.fulfillment,
        scheduledFor: body.fulfillment.scheduledFor
          ? new Date(body.fulfillment.scheduledFor)
          : undefined,
      },
      notes: body.notes,
      // Override caller metadata before any intent creation can be attempted.
      metadata: { ...body.metadata, paymentSetup: 'started' },
    });

    if (orderResult.isErr()) {
      throw orderResult.error;
    }

    const order = orderResult.value;

    // 2. Create the provider intent outside the placement transaction.
    let paymentResult;
    try {
      paymentResult = await this.paymentGateway.createPaymentIntent({
        orderId: order.id,
        amount: order.total,
        currency: order.total.currency,
      });
    } catch (paymentError) {
      // A timeout can occur after Stripe created an intent. Keep the placed
      // order and its reservation available for investigation/reconciliation.
      this.logger.error(
        `Payment setup unresolved for order ${order.id}; reservation retained for review`,
        paymentError
      );
      throw paymentError;
    }

    // 3. Update the order with the payment provider ID — compensate by cancelling PaymentIntent on failure
    const updatedOrder = order.updatePayment({
      provider: this.paymentGateway.provider,
      providerPaymentId: paymentResult.paymentIntentId,
    });

    const saveResult = await this.orderRepository.save(updatedOrder, order.status);
    if (saveResult.isErr()) {
      // Compensate: cancel the PaymentIntent since order update failed
      try {
        await this.paymentGateway.cancelPaymentIntent(paymentResult.paymentIntentId);
      } catch (cancelError) {
        this.logger.error(
          `CRITICAL: Failed to cancel PaymentIntent ${paymentResult.paymentIntentId} after order save failure`,
          cancelError
        );
      }
      throw saveResult.error;
    }

    // 4. Record the payment attempt in the payments table
    const paymentRecord: Payment = {
      id: idGen.generate(),
      orderId: order.id,
      storeId: order.storeId,
      provider: this.paymentGateway.provider,
      providerPaymentId: paymentResult.paymentIntentId,
      method: order.payment.method,
      status: PaymentStatus.Initiated,
      amount: order.total,
      metadata: {},
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const recordResult = await this.paymentRepository.record(paymentRecord);
    if (recordResult.isErr()) {
      this.logger.error(
        `Failed to record payment for order ${order.id}: ${recordResult.error.message}`
      );
    }

    return {
      clientSecret: paymentResult.providerData.clientSecret as string | undefined,
      paymentIntentId: paymentResult.paymentIntentId,
      orderId: order.id,
      amount: order.total.amount.toString(),
      currency: order.total.currency,
      providerData: paymentResult.providerData,
    };
  }

  /**
   * Handle provider webhook events using normalized PaymentEvent.
   */
  async handleWebhookEvent(payload: Uint8Array, signature: string): Promise<void> {
    const event = this.paymentGateway.parseWebhookEvent(payload, signature);

    // Durable idempotency: skip already-processed events
    if (await this.webhookEventLog.isDuplicate(event.provider, event.providerEventId)) {
      this.logger.log(`Duplicate webhook event skipped: ${event.kind} (${event.providerEventId})`);
      return;
    }

    this.logger.log(`Payment event: ${event.kind} (${event.providerEventId})`);

    switch (event.kind) {
      case 'PaymentConfirmed': {
        if (!event.orderId) {
          this.logger.warn('PaymentConfirmed without orderId');
          break;
        }

        const result = await this.confirmOrder.execute({
          orderId: event.orderId,
          provider: event.provider,
          providerEventId: event.providerEventId,
          paymentIntentId: event.providerPaymentId,
          amount: event.amount,
          currency: event.currency,
        });

        if (result.isErr()) {
          // Throw so provider retries the webhook for transient failures
          throw new Error(`Failed to confirm order ${event.orderId}: ${result.error.message}`);
        }

        if (result.value.payment.status === PaymentStatus.ReviewRequired) {
          this.logger.warn(`Payment review required for order ${event.orderId}`);
        } else {
          this.logger.log(`Order ${event.orderId} confirmed via webhook`);
        }
        break;
      }

      case 'PaymentFailed': {
        // Record failure in payments table for audit trail
        if (event.orderId) {
          // Look up the order first to get accurate storeId and amount
          const orderResult = await this.orderRepository.findById(event.orderId);
          const order = orderResult.isOk() ? orderResult.value : null;

          const failedPayment: Payment = {
            id: idGen.generate(),
            orderId: event.orderId,
            storeId: order?.storeId ?? '',
            provider: event.provider,
            providerPaymentId: event.providerPaymentId,
            providerEventId: event.providerEventId,
            method: order?.payment.method ?? PaymentMethod.Card,
            status: PaymentStatus.Failed,
            amount: order?.total ?? { amount: BigInt(0), currency: 'USD' as CurrencyCode },
            metadata: { reason: event.reason },
            createdAt: new Date(),
            updatedAt: new Date(),
          };

          const recordResult = await this.paymentRepository.record(failedPayment);
          if (recordResult.isErr()) throw recordResult.error;
          this.logger.warn(`Payment failed for order ${event.orderId}: ${event.reason}`);
        }
        break;
      }

      case 'PaymentPending':
        this.logger.log(
          `Payment pending for order ${event.orderId ?? 'unknown'} (${event.providerPaymentId})`
        );
        break;

      case 'Unknown':
        this.logger.debug(`Unhandled provider event type: ${event.rawType}`);
        break;
    }

    // Record event only after successful processing
    await this.webhookEventLog.record(event.provider, event.providerEventId, event.kind);
  }
}
