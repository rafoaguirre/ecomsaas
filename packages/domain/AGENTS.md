# Domain

This is the dependency-free core shared by the API, worker and both web apps. Keep runtime dependencies empty. No I/O, logging, transport DTOs, persistence or framework imports. [Application](../application/AGENTS.md) owns ports and workflows. [Validation](../validation/AGENTS.md) owns Zod parsing.

## Changing a rule

- Put plain shapes in `src/entities`, value types and arithmetic in `src/value-objects`, and aggregate behavior in `src/models`. Follow the adjacent PascalCase files and export through the directory barrel. Use type imports for interfaces.
- Follow [OrderModel](src/models/OrderModel.ts) for private constructors, validated `create` and `fromData` paths, and immutable updates. Preserve [snapshot](src/core/Entity.ts) semantics for nested data, dates and bigint. Reuse [validators](src/models/validation.ts) and [typed errors](src/errors/DomainErrors.ts) such as `ValidationError` for bad input and `InvariantError` for invalid mutations.
- [MoneyVO](src/value-objects/MoneyVO.ts) uses bigint minor units. Use its factories and currency-aware arithmetic. Checkout accepts a subset of domain currencies and has its own [amount limit](src/value-objects/Money.ts).
- Check [commerce roles](src/commerce-roles.ts) in both guards and clients. Preserve the customer fallback for malformed roles. `vendorTransitions` limits the order state machine using payment method and status. Test both permitted and refused actions.
- The [inventory badge](src/models/ProductModel.ts) and the [alert job](../application/src/ports/automation.ts) deliberately use different defaults for `DEFAULT_LOW_STOCK_THRESHOLD`. Check [the boundary cases](src/models/ProductModel.test.ts) before changing `stockLevel`.

Run `pnpm --filter @ecomsaas/domain test`. Rebuild domain before checking downstream packages that resolve its declarations.
