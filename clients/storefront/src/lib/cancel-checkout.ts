import type {
  CheckoutCancellationRequest,
  CheckoutCancellationResponse,
} from '@ecomsaas/contracts';
import { checkoutClient } from './api-client';
import { withCartLock, type CheckoutCart } from './checkout-access';
import { readOwnedOrder } from './checkout-receipt';
import { requireMatch } from './checkout-request';

export type CancellationTarget = {
  id: string;
  storeId: string;
  buyerId: string;
  referenceId: string;
  snapshot: CheckoutCancellationRequest;
};

// Cancelling a reservation does not consume or reconstruct any cart lines.
// Normal receipt reconciliation retires the matching checkout on the next visit.
export function cancelCheckout(
  cart: CheckoutCart,
  target: CancellationTarget,
  signal: AbortSignal
) {
  return withCartLock(
    cart,
    async (access) => {
      const { buyerId, id, storeId, snapshot } = target;
      requireMatch(access.user === buyerId);
      const order = await readOwnedOrder(access, id, signal);
      requireMatch(
        order.referenceId === target.referenceId &&
          order.storeId === storeId &&
          order.payment.providerPaymentId === snapshot.paymentIntentId &&
          order.metadata?.fingerprint === snapshot.fingerprint &&
          order.total.amount === snapshot.amount &&
          order.total.currency === snapshot.currency
      );
      if (order.payment.status === 'PAID') return 'verify' as const;
      if (order.status === 'CANCELLED' && order.payment.status === 'CANCELLED')
        return 'cancelled' as const;
      if (order.status !== 'PLACED' || !['PENDING', 'CANCELLED'].includes(order.payment.status))
        return 'review' as const;
      await access.confirm();
      const response = await checkoutClient(
        buyerId,
        access.check
      ).post<CheckoutCancellationResponse>(
        '/api/v1/stores/' +
          encodeURIComponent(storeId) +
          '/checkout/' +
          encodeURIComponent(id) +
          '/cancel',
        snapshot,
        { signal }
      );
      await access.confirm();
      return response.kind;
    },
    signal,
    'immediate'
  );
}
