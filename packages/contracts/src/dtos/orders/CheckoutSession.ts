import type { Address } from '@ecomsaas/domain/value-objects';
import type { CreateOrderRequest } from './CreateOrderRequest';
export type CreateCheckoutSessionRequest = CreateOrderRequest & { attemptId: string };

// A refused attempt must never be mistaken for a receipt for another order.
export type CheckoutAttemptResponse = { orderId: string } | { conflictOrderId: string };

export interface CheckoutSessionResponse {
  paid?: boolean;
  /** @deprecated Use providerData.clientSecret — kept for Stripe backward compat. */
  clientSecret?: string;
  paymentIntentId: string;
  orderId: string;
  amount: string;
  currency: string;
  /** Provider-specific data (e.g. Stripe clientSecret, crypto wallet address). */
  providerData: Record<string, unknown>;
}

type CheckoutPaymentSnapshot = Pick<
  CheckoutSessionResponse,
  'paymentIntentId' | 'amount' | 'currency'
> & {
  fingerprint: string;
};
export type CheckoutCancellationRequest = CheckoutPaymentSnapshot;
export interface CheckoutCancellationResponse {
  kind: 'cancelled' | 'busy' | 'verify' | 'review';
}

export type CheckoutRecoveryRequest = CheckoutPaymentSnapshot &
  (
    | { mode: 'shipping'; recipientName: string; address: Omit<Address, 'street2'> }
    | { mode: 'resume' }
    | { mode: 'approve'; previousApproval?: string }
  );

export type CheckoutRecoveryResponse =
  | { kind: 'updated'; fingerprint: string }
  | { kind: 'ready'; session: CheckoutSessionResponse }
  | { kind: 'approved'; approvalId: string }
  | { kind: 'verify' | 'expired' | 'review' | 'busy' };
