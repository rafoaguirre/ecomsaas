# Order access and fulfillment

Scope lists by authenticated buyer or verified store owner. Call `assertOrderAccess` before enrichment. Keep details uncached and summaries narrow.

Direct orders start with `paymentSetup: not_started` without contacting Stripe. Direct orders and checkout share `place_order_atomic_v3` for store-local references, items and reservations.

Enforce `vendorTransitions` and pass the previous status to `save_order_atomic`. Surface conflicts. Fulfillment never confirms payment, refunds or releases stock. Send email only from committed transitions.

Test both access paths with HTTP specs `order-isolation orders` and `node --test test/db/order-isolation.test.mjs`.
