export const WORKER_JOBS = {
  PAYMENT_RECONCILIATION: 'cron.payment-reconciliation',
  LOW_STOCK_ALERTS: 'cron.low-stock-alerts',
  STALE_ORDER_CLEANUP: 'cron.stale-order-cleanup',
} as const;

export const DEFAULT_LOW_STOCK_THRESHOLD = 10;
export const DEFAULT_STALE_ORDER_MAX_AGE_HOURS = 72;
