import type { Address, Payment, PaymentStatus, Result } from '@ecomsaas/domain';

export interface CheckoutSnapshot {
  orderId: string;
  userId: string;
  storeId: string;
  paymentIntentId: string;
  fingerprint: string;
  amount: string;
  currency: string;
}

export interface ShippingDetails {
  recipientName: string;
  address: Omit<Address, 'street2'>;
}

export interface CheckoutShippingStore {
  correctShipping(
    snapshot: CheckoutSnapshot,
    original: ShippingDetails,
    replacement: ShippingDetails,
    fingerprint: string
  ): Promise<'updated' | 'busy' | 'review'>;
}

/**
 * Repository port for the Payment entity.
 *
 * Records individual payment attempts/events as first-class rows.
 * The orders.payment JSONB summary is updated separately via OrderRepository.
 */
export interface PaymentRepository {
  checkCheckoutPayment(
    snapshot: CheckoutSnapshot,
    approvalId?: string,
    previousApproval?: string
  ): Promise<'ready' | 'busy' | 'review'>;
  attachIntent(orderId: string, userId: string, provider: string, intent: string): Promise<void>;
  /**
   * Record a new payment attempt/event.
   */
  record(payment: Payment): Promise<Result<Payment, Error>>;

  /**
   * Find all payments for a given order.
   */
  findByOrderId(orderId: string): Promise<Payment[]>;

  /**
   * Update the status of an existing payment record.
   */
  updateStatus(id: string, status: PaymentStatus): Promise<Result<void, Error>>;
}
