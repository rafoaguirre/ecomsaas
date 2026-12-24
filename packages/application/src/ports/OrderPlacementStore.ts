import type { CreateOrderInput, OrderModel, Result } from '@ecomsaas/domain';

/** Creates the order, allocates its reference and reserves stock in one transaction. */
export interface OrderPlacementStore {
  placeOrder(input: Omit<CreateOrderInput, 'referenceId'>): Promise<Result<OrderModel, Error>>;
}

/** A competing attempt is evidence for review only, never for payment or cart cleanup. */
export interface CheckoutConflictStore {
  recordShippingConflict(
    attemptOrderId: string,
    buyerId: string,
    storeId: string,
    items: ReadonlyArray<{ productId: string; quantity: number }>
  ): Promise<Result<void, Error>>;
  findCheckoutConflict(
    attemptOrderId: string,
    buyerId: string,
    storeId: string
  ): Promise<string | undefined>;
}
