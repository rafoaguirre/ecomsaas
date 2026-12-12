import type { OrderModel } from '@ecomsaas/domain';

export interface FindStaleOrdersInput {
  readonly placedBefore: Date;
  readonly after?: { readonly createdAt: Date; readonly id: string };
}

/** Each page has at most this many orders, sorted by millisecond timestamp and ID. */
export const STALE_ORDER_BATCH_SIZE = 100;

export type StaleOrderCancellationOutcome =
  | { readonly status: 'cancelled'; readonly unitsReleased: number }
  | { readonly status: 'conflict' };

/**
 * Focused port for the worker-driven stale-order cleanup flow.
 *
 * The application layer decides which orders are eligible for cancellation.
 * The adapter owns the atomic persistence side effects required to persist the
 * cancellation and restore inventory together.
 */
export interface StaleOrderCleanupStore {
  /** Returns the next stable page. A page shorter than STALE_ORDER_BATCH_SIZE ends the scan. */
  findStaleOrders(input: FindStaleOrdersInput): Promise<OrderModel[]>;
  claimPaymentCancellation(order: OrderModel): Promise<boolean>;
  cancelOrder(order: OrderModel, expectedOrder: OrderModel): Promise<StaleOrderCancellationOutcome>;
}
