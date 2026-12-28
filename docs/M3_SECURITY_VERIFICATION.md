# M3 commerce security verification

The [active milestone](IMPLEMENTATION_PLAN.md#active-delivery-milestones) covers the buyer, vendor and public demo journeys. The tests use synthetic identities, orders, payment records and secrets. No live account, payment provider or shared database is required.

## What the checks establish

| Boundary              | Acceptance condition                                                                                                                                                                                                                                                                                                                                                   | Evidence                                                                                                                                                                                                                                              |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Order API             | Each buyer and vendor gets the correct list and detail. A vendor cannot list another store's orders. A denied detail request stops before customer name lookup. Only the owning vendor can advance fulfillment in these scenarios. A denied update leaves the order confirmed and the allowed update saves exactly once.                                               | [API order tests](../backends/api/test/e2e/order-isolation.e2e.spec.ts)                                                                                                                                                                               |
| Direct database reads | Two buyers each order from both stores. Unfiltered queries show each buyer their purchases, each vendor their sales and guests no orders. Order lines follow their parent. The payment ledger stays private. Only the owning vendor gets the store's paid total. Direct status changes affect zero rows.                                                               | [Migrated database tests](../test/db/order-isolation.test.mjs)                                                                                                                                                                                        |
| Catalog and recovery  | Store ownership governs product writes and uploads. Buyer and store identity govern order recovery and shipping changes.                                                                                                                                                                                                                                               | [Products](../backends/api/test/e2e/products.e2e.spec.ts), [uploads](../backends/api/test/e2e/product-images.e2e.spec.ts), [checkout](../backends/api/src/checkout/checkout.service.spec.ts), [orders](../backends/api/test/e2e/orders.e2e.spec.ts)   |
| Checkout limits       | The strict per-client limits over 60 seconds are 5 each for create, cancel and resume and 10 each for recovery and lookup. Requests beyond the limit receive 429. Cancel, recovery and resume have independent allowances and recover after the block expires.                                                                                                         | [Route tests](../backends/api/test/e2e/health.e2e.spec.ts), [storage tests](../backends/api/src/common/rate-limit-storage.spec.ts)                                                                                                                    |
| Secrets               | Server settings stay out of login HTML and published runtime settings. Traces exclude raw authorization, provider secrets, personal data and payment identifiers. The CI secret scan remains enabled.                                                                                                                                                                  | [Runtime settings](../clients/storefront/src/lib/runtime.test.ts), [trace assertions](../backends/api/test/e2e/commerce-trace.e2e.spec.ts), [CI](../.github/workflows/ci.yml)                                                                         |
| Browser responses     | Private login pages constrain image sources. Sign-in errors redirect to the configured site without the original error value, with private no-store caching and no referrer. Buyer order and vendor catalog pages carry no-store and their image policies. Payment returns strip sensitive query values. Guest pages restrict framing, content sniffing and referrers. | [Built clients](../scripts/ops/tests/portfolio.test.mjs), [buyer detail](../test/browser/checkout-shipping.test.mjs), [vendor dashboard](../test/browser/vendor-fixture.mjs), [payment returns](../clients/storefront/src/lib/payment-return.test.ts) |

### Why both order tests matter

The [storefront](../clients/storefront/src/lib/order-query.ts) and [vendor dashboard](../clients/vendor/src/lib/order-query.ts) read orders directly through Supabase. The database suite installs every migration in a fresh PGlite database, simulates the current user and grants fixture roles enough access to exercise row-level security. Even a test-only status update grant must leave fulfillment unchanged. These grants exist only in the disposable database.

The API uses service-level access. Its test keeps the real authentication and role guards, ownership verifier, services and use cases. The in-memory repositories deliberately expose both stores to the service. A successful read and write by the proper owner prevent a blanket denial from passing the tests.

## Reproduce

Use a clean development checkout with workspace dependencies and Chrome installed. The HTTP and browser suites need loopback listeners. Run from the repository root.

```sh
pnpm build
pnpm test
node --test test/db/order-isolation.test.mjs
pnpm --filter @ecomsaas/api test:e2e
node --test scripts/ops/tests/portfolio.test.mjs
node --test test/browser/checkout-shipping.test.mjs test/browser/vendor-images.test.mjs
```

The existing CI jobs run these suites on pull requests that change code. A failed assertion requires investigation. Keep test credentials synthetic and keep raw logs private.

## Evidence limits

These checks cover the application and migration behavior in the fixtures. Hosted grants, proxy client identity, headers after TLS termination and limits across multiple instances require separate evidence. The rate limiter stores counters per process. The private image policy covers image sources only. This review establishes no general security certification.

Keep M3 open for [hosted collection and alert delivery](../infra/monitoring/STACK.md#alerting-and-verification) and [end-to-end performance](COMMERCE_BENCHMARKS.md). The local benchmarks remain opt-in and independent of these tests.
