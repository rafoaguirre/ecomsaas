import { ORDER_PAGE_SIZE, pageWindow } from '@ecomsaas/api-client';
import { OrderStatus } from '@ecomsaas/domain';

/**
 * Re-export shared order display utilities from @ecomsaas/ui,
 * plus vendor-specific constants.
 */

export {
  ORDER_STATUS_CONFIG,
  paymentLabel,
  formatMoney,
  formatDate,
  formatDateTime,
  formatAddress,
} from '@ecomsaas/ui/order-utils';

export type OrderSearchParams = { status?: string | string[]; offset?: string | string[] };

export function orderListState(params: OrderSearchParams) {
  const status = Object.values(OrderStatus).find((value) => value === params.status);
  return {
    page: pageWindow(params.offset, ORDER_PAGE_SIZE),
    filters: status ? { status } : undefined,
  };
}

/** Statuses shown in the vendor filter bar (excludes terminal refund states for cleaner UX). */
export const FILTERABLE_STATUSES = [
  'PLACED',
  'CONFIRMED',
  'PROCESSING',
  'PACKED',
  'IN_TRANSIT',
  'DELIVERED',
  'COMPLETED',
  'CANCELLED',
] as const;
