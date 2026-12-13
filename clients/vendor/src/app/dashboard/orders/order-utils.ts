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
