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
    private readonly idGen: IdGenerator
  ) {}

  async execute(
    event: PaymentEvent
  ): Promise<'duplicate' | 'review' | 'confirmed' | 'failed' | 'pending' | 'ignored'> {
    if (await this.webhookEventLog.isDuplicate(event.provider, event.providerEventId)) {
      return 'duplicate';
    }
    let outcome: 'review' | 'confirmed' | 'failed' | 'pending' | 'ignored' = 'ignored';

    switch (event.kind) {
      case 'PaymentConfirmed': {
        if (!event.orderId) break;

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

        outcome =
          result.value.payment.status === PaymentStatus.ReviewRequired ? 'review' : 'confirmed';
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
          outcome = 'failed';
        }
        break;
      }
      case 'PaymentPending':
        outcome = 'pending';
        break;
      case 'Unknown':
        break;
    }

    // Record event only after successful processing
    await this.webhookEventLog.record(event.provider, event.providerEventId, event.kind);
    return outcome;
  }
}
