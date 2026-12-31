# Order access and fulfillment

Follow the [API guide](../../AGENTS.md). [OrdersService](orders.service.ts) coordinates access and enrichment. [SupabaseOrderRepository](repositories/supabase-order.repository.ts) implements placement, conflict lookup and order persistence for both orders and [checkout](../checkout/AGENTS.md).

- Derive customer list scope from the signed-in user. Check ownership before listing a store or changing an order's status. For a single order, call `assertOrderAccess` before enrichment. Keep private detail responses uncached and [summaries](dto/order.mapper.ts) narrower than details.
- Direct order creation sets `paymentSetup` to `not_started` and makes no provider call. Both flows use `PlaceOrder` and `place_order_atomic_v3`. Preserve one transaction for the store reference, order, items and reservation. A display reference is unique only within a store.
- [UpdateOrderStatus](../../../../packages/application/src/use-cases/orders/UpdateOrderStatus.ts) uses `vendorTransitions` and passes the previous status to `save_order_atomic`. Surface concurrent edits as conflicts. Fulfillment must not issue refunds, confirm provider payments or release stock. Let committed transitions feed the email outbox.

Run `pnpm --filter @ecomsaas/api test:e2e order-isolation orders` and `node --test test/db/order-isolation.test.mjs`. The HTTP and direct database paths have separate access checks. For status changes also check the [vendor actions](../../../../clients/vendor/AGENTS.md) and buyer history.
