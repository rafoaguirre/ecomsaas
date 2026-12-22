export type ReconciledPaymentState =
  | 'pending'
  | 'paid'
  | 'processing'
  | 'failed'
  | 'cancelled'
  | 'unknown';

export interface ReconciledPaymentStatus {
  readonly providerPaymentId: string;
  readonly state: ReconciledPaymentState;
  readonly rawStatus: string;
  readonly amount?: number;
  readonly currency?: string;
  readonly failureReason?: string;
  /** Order identity returned by the provider, independent of the lookup key. */
  readonly providerOrderId?: string;
  /** True only for an unpaid or cancelled intent with no funds received or authorized. */
  readonly cancellationSafe?: boolean;
}

/**
 * Focused port for checking the provider's latest status for an in-flight
 * payment intent during worker-driven reconciliation.
 */
export interface PaymentReconciliationGateway {
  readonly provider: string;
  lookupPaymentStatus(providerPaymentId: string): Promise<ReconciledPaymentStatus>;
}

/** A successful call must return the provider's confirmed cancellation state. */
export interface PaymentCancellationGateway {
  cancelPayment(providerPaymentId: string): Promise<ReconciledPaymentStatus>;
}
