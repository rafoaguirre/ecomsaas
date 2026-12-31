# Application use cases

`src/use-cases` coordinates domain behavior through [ports](src/ports/index.ts). Only import domain and local code. Accept narrow constructor dependencies, for example `Pick<OrderRepository, 'findById'>`, and export new public symbols through the appropriate barrels. Check the [API](../../backends/api/AGENTS.md) and [worker](../../backends/worker/AGENTS.md) wiring before changing a port.

## Preserve these boundaries

- [PlaceOrder](src/use-cases/orders/PlaceOrder.ts) reads active products, calculates totals from the catalog and calls one placement operation. Leave stock reservation and persistence atomic. [CompleteOnboarding](src/use-cases/stores/CompleteOnboarding.ts) similarly commits the first store and completion marker together. Deliberate store creation uses a different use case.
- [StartCheckout](src/use-cases/orders/StartCheckout.ts) owns setup. [RecoverCheckout](src/use-cases/orders/RecoverCheckout.ts) has no placement or intent-creation capability. [CancelCheckout](src/use-cases/orders/CancelCheckout.ts) separates inspection, claim and completion around provider I/O. Preserve reservations on uncertain outcomes. Review reconciliation and stale cleanup alongside buyer changes.
- Preserve each caller's failure contract. Some operations return domain `Result`, recovery returns discriminated outcomes, and webhook processing throws on transient failures so the provider can retry. Record a webhook only after processing succeeds.
- For automation, change [job identifiers and defaults](src/ports/automation.ts) with both producers. Keep provider SDKs in [adapters](../infrastructure/AGENTS.md).

Run `pnpm --filter @ecomsaas/application test`. Add adjacent tests with port doubles for replay, rejection and competing writes. Exercise setup and recovery via the [checkout service specs](../../backends/api/src/checkout/checkout.service.spec.ts). Verify transactional guarantees in [database tests](../../supabase/AGENTS.md).
