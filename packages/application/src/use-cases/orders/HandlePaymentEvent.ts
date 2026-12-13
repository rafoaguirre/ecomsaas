import { PaymentStatus, type Payment } from '@ecomsaas/domain';
import type {
  PaymentEvent,
  IdGenerator,
  OrderRepository,
  PaymentRepository,
  WebhookEventLog,
} from '../../ports';
import type { ConfirmOrder } from './ConfirmOrder';

export class HandlePaymentEvent {
  constructor(
    private readonly confirmOrder: Pick<ConfirmOrder, 'execute'>,
    private readonly orderRepository: Pick<OrderRepository, 'findById'>,
    private readonly paymentRepository: Pick<PaymentRepository, 'record'>,
    private readonly webhookEventLog: WebhookEventLog,
    private readonly idGen: IdGenerator,
    private readonly logger: {
      log(message: string): void;
      warn(message: string): void;
      debug(message: string): void;
    }
  ) {}

  async execute(event: PaymentEvent): Promise<void> {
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
          if (orderResult.isErr()) throw orderResult.error;
          const order = orderResult.value;

          if (
            order.payment.providerPaymentId !== event.providerPaymentId ||
            order.payment.provider !== event.provider
          )
            throw new Error('Failed payment does not match the order');
          const failedPayment: Payment = {
            id: this.idGen.generate(),
            orderId: event.orderId,
            storeId: order.storeId,
            provider: event.provider,
            providerPaymentId: event.providerPaymentId,
            providerEventId: event.providerEventId,
            method: order.payment.method,
            status: PaymentStatus.Failed,
            amount: order.total,
            metadata: { reason: event.reason },
            createdAt: new Date(),
            updatedAt: new Date(),
          };

          const recordResult = await this.paymentRepository.record(failedPayment);
          if (recordResult.isErr()) throw recordResult.error;
          this.logger.warn(`Payment failed for order ${event.orderId}`);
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
