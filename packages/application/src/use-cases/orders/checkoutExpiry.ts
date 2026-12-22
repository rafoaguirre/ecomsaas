import type { OrderModel } from '@ecomsaas/domain';
import { DEFAULT_STALE_ORDER_MAX_AGE_HOURS } from '../../ports';

// Allow setup retries for less than one provider idempotency window. Once
// attached, never reopen an order eligible for routine stale cleanup.
export function checkoutExpired(order: OrderModel) {
  const age = Date.now() - order.createdAt.getTime();
  const hours = order.payment.providerPaymentId ? DEFAULT_STALE_ORDER_MAX_AGE_HOURS : 22;
  return !Number.isFinite(age) || age >= hours * 3600000;
}
