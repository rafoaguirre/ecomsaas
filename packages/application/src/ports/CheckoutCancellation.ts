import type { CheckoutSnapshot } from './PaymentRepository';

export type CancellationResult = 'cancelled' | 'busy' | 'verify' | 'review';
export interface CheckoutCancellationStore {
  /** Repeat the same ownership, inventory and payment checks under the order lock at each step. */
  cancellationStep(
    snapshot: CheckoutSnapshot,
    step: 'inspect' | 'claim' | 'finish'
  ): Promise<CancellationResult | 'ready' | 'recorded' | 'missing'>;
}

export interface CheckoutCancellationGateway {
  inspectCancellation(
    snapshot: CheckoutSnapshot
  ): Promise<'unpaid' | 'cancelled' | 'verify' | 'review'>;
  cancelUnpaidIntent(snapshot: CheckoutSnapshot): Promise<'cancelled' | 'verify' | 'review'>;
}
