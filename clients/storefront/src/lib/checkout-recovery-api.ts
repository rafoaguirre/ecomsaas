import type { CheckoutRecoveryRequest, CheckoutRecoveryResponse } from '@ecomsaas/contracts';
import { checkoutClient } from './api-client';
import type { CheckoutAccess } from './checkout-access';

export function requestRecovery(
  { user, check }: CheckoutAccess,
  storeId: string,
  orderId: string,
  request: CheckoutRecoveryRequest,
  signal?: AbortSignal
) {
  check();
  return checkoutClient(user, check).post<CheckoutRecoveryResponse>(
    '/api/v1/stores/' +
      encodeURIComponent(storeId) +
      '/checkout/' +
      encodeURIComponent(orderId) +
      '/recover',
    request,
    { signal }
  );
}
