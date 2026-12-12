import type { CreateOrderInput, OrderModel, Result } from '@ecomsaas/domain';

/** Creates the order, allocates its reference and reserves stock in one transaction. */
export interface OrderPlacementStore {
  placeOrder(input: Omit<CreateOrderInput, 'referenceId'>): Promise<Result<OrderModel, Error>>;
}
