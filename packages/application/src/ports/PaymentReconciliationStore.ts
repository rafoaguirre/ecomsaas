import type { OrderModel, Payment } from '@ecomsaas/domain';

export type PaymentReconciliationSaveOutcome = 'saved' | 'conflict';

/**
 * Focused persistence port for payment reconciliation.
 *
 * The application layer decides how provider state maps back to domain updates.
 * The adapter owns querying candidate orders and persisting the resulting order
 * and payment-record changes.
 */
export interface PaymentReconciliationStore {
  /** Return at most 100 eligible rows in ascending millisecond timestamp/id order. */
  findOrdersNeedingReconciliation(after?: { createdAt: Date; id: string }): Promise<OrderModel[]>;
  /** Hold conflicting provider evidence without attributing a foreign receipt to this order. */
  holdUnverifiedPayment(expectedOrder: OrderModel): Promise<PaymentReconciliationSaveOutcome>;
  /** Commit the narrow payment/order transition and its ledger record together. */
  savePaymentOutcome(
    order: OrderModel,
    expectedOrder: OrderModel,
    payment: Payment
  ): Promise<PaymentReconciliationSaveOutcome>;
}
