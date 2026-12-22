import {
  OrderStatus,
  PaymentStatus,
  type CurrencyCode,
  type OrderModel,
  type Payment,
} from '@ecomsaas/domain';
import type { IdGenerator, ReconciledPaymentStatus } from '../../ports';

export function matchesUnfundedIntent(order: OrderModel, observation: ReconciledPaymentStatus) {
  return (
    observation.providerPaymentId === order.payment.providerPaymentId &&
    observation.providerOrderId === order.id &&
    observation.cancellationSafe === true &&
    Number.isSafeInteger(observation.amount) &&
    String(observation.amount) === order.total.amount.toString() &&
    observation.currency?.toUpperCase() === order.total.currency
  );
}

interface Receipt {
  readonly provider: string;
  readonly providerPaymentId: string;
  /** Webhooks carry an event ID. Polls use a stable observation key. */
  readonly providerEventId?: string;
  readonly amount?: number;
  readonly currency?: string;
}

/** Both signed webhooks and provider polling must evaluate the actual receipt. */
export function preparePaymentReceipt(
  order: OrderModel,
  receipt: Receipt,
  now: Date,
  ids: IdGenerator
): { updatedOrder: OrderModel; payment: Payment } {
  if (
    receipt.amount === undefined ||
    !Number.isSafeInteger(receipt.amount) ||
    receipt.amount < 0 ||
    !receipt.currency
  ) {
    throw new Error('Missing or invalid payment receipt amount or currency');
  }
  const amount = {
    amount: BigInt(receipt.amount),
    currency: receipt.currency.toUpperCase() as CurrencyCode,
  };
  const matches = amount.amount === order.total.amount && amount.currency === order.total.currency;
  const status = matches ? PaymentStatus.Paid : PaymentStatus.ReviewRequired;
  const payment: Payment = {
    id: ids.generate('payment'),
    orderId: order.id,
    storeId: order.storeId,
    provider: receipt.provider,
    providerPaymentId: receipt.providerPaymentId,
    providerEventId:
      receipt.providerEventId ??
      `reconciliation:${receipt.providerPaymentId}:${status}:${amount.amount}:${amount.currency}`,
    method: order.payment.method,
    status,
    amount,
    metadata: {
      source: receipt.providerEventId ? 'payment-webhook' : 'payment-reconciliation',
      rawStatus: 'succeeded',
    },
    createdAt: now,
    updatedAt: now,
  };

  let updatedOrder = order.updatePayment({
    status,
    provider: receipt.provider,
    providerPaymentId: receipt.providerPaymentId,
  });
  if (!matches) {
    if (order.payment.status !== PaymentStatus.ReviewRequired) {
      updatedOrder = updatedOrder.addNote({
        id: ids.generate('note'),
        targetId: order.id,
        target: 'notification',
        note: `Payment amount mismatch for ${receipt.providerPaymentId}. Expected ${order.total.amount} ${order.total.currency}, received ${amount.amount} ${amount.currency}. Manual review required.`,
        createdAt: now,
      });
    }
  } else if (order.status === OrderStatus.Placed) {
    updatedOrder = updatedOrder.confirm();
  }
  return { updatedOrder, payment };
}
