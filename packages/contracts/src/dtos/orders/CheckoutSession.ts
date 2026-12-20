import type { CreateOrderRequest } from './CreateOrderRequest';
export type CreateCheckoutSessionRequest = CreateOrderRequest & { attemptId: string };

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

export type CheckoutRecoveryRequest = Pick<
  CheckoutSessionResponse,
  'paymentIntentId' | 'amount' | 'currency'
> & {
  fingerprint: string;
} & ({ mode: 'resume' } | { mode: 'approve'; previousApproval?: string });

export type CheckoutRecoveryResponse =
  | { kind: 'ready'; session: CheckoutSessionResponse }
  | { kind: 'approved'; approvalId: string }
  | { kind: 'verify' | 'expired' | 'review' | 'busy' };
