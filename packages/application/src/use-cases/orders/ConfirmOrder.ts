import { PaymentMethod, OrderStatus, err, ok } from '@ecomsaas/domain';
import type { OrderModel, Result } from '@ecomsaas/domain';
import type { IdGenerator, OrderRepository, PaymentReconciliationStore } from '../../ports';
import { preparePaymentReceipt } from './paymentReceipt';

export interface ConfirmOrderInput {
  orderId: string;
  provider: string;
  providerEventId: string;
  paymentIntentId: string;
  /** Amount received in smallest currency units, independent of the requested amount. */
  amount: number;
  currency: string;
}

/** Persist a signed provider receipt and the resulting payment state together. */
export class ConfirmOrder {
  constructor(
    private readonly orderRepository: Pick<OrderRepository, 'findById'>,
    private readonly receiptStore: Pick<PaymentReconciliationStore, 'savePaymentOutcome'>,
    private readonly ids: IdGenerator
  ) {}

  async execute(input: ConfirmOrderInput): Promise<Result<OrderModel, Error>> {
    const found = await this.orderRepository.findById(input.orderId);
    if (found.isErr()) return err(found.error);
    const order = found.value;
    if (
      [OrderStatus.Cancelled, OrderStatus.Refunded, OrderStatus.PartiallyRefunded].includes(
        order.status
      )
    ) {
      return err(
        new Error('Payment received for a cancelled or refunded order; manual review required')
      );
    }

    // A verified success may be the first response after a timed-out setup.
    const setupUnresolved =
      !order.payment.providerPaymentId &&
      !order.payment.provider &&
      order.payment.method === PaymentMethod.Stripe &&
      input.provider === 'stripe' &&
      order.metadata.paymentSetup === 'started';
    if (
      !input.providerEventId ||
      !input.paymentIntentId ||
      (!setupUnresolved &&
        (order.payment.providerPaymentId !== input.paymentIntentId ||
          order.payment.provider !== input.provider))
    ) {
      return err(new Error('Payment intent does not match the order; manual review required'));
    }

    const { updatedOrder, payment } = preparePaymentReceipt(
      order,
      {
        provider: input.provider,
        providerPaymentId: input.paymentIntentId,
        providerEventId: input.providerEventId,
        amount: input.amount,
        currency: input.currency,
      },
      new Date(),
      this.ids
    );
    const outcome = await this.receiptStore.savePaymentOutcome(updatedOrder, order, payment);
    if (outcome === 'conflict') return err(new Error('Payment confirmation concurrency conflict'));
    return ok(updatedOrder);
  }
}
