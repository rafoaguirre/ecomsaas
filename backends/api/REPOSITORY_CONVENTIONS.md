# Repository Conventions

This document describes the repository pattern conventions used across the API backend.

## Architecture

```
Application Layer (ports)      API Layer (adapters)
─────────────────────────      ───────────────────────────────────
StoreRepository (interface) ←── SupabaseStoreRepository (concrete)
ProductRepository           ←── SupabaseProductRepository
UserRepository              ←── SupabaseUserRepository
VendorProfileRepository     ←── SupabaseVendorProfileRepository
OrderRepository             ←── SupabaseOrderRepository
```

- **Ports** live in `packages/application/src/ports/` and define persistence contracts.
- Feature repositories live in `src/<module>/repositories/`. Checkout also has [payment](src/checkout/supabase-payment.repository.ts) and [webhook](src/checkout/supabase-webhook-event-log.ts) adapters directly under `src/checkout/`.
- Application use cases depend on port interfaces, never on concrete adapters.

## Return Type Conventions

| Operation            | Return Type                                     | Rationale                                    |
| -------------------- | ----------------------------------------------- | -------------------------------------------- |
| Find by ID/slug      | `Result<Model, NotFoundError>`                  | "Not found" is an expected business outcome  |
| List/query           | `Model[]` or `{ data: Model[], total: number }` | Follow the port and preserve filtered counts |
| Save (create/update) | `Result<Model, Error>`                          | Distinguish rejection from uncertainty       |
| Delete               | `Result<void, Error>`                           | Distinguish rejection from uncertainty       |
| Existence check      | `boolean`                                       | Simple predicate                             |

Check the [port signature](../../packages/application/src/ports/index.ts) and its caller. A missing row can be a typed `Result` error. A failed read can throw, and a failed write can return an error result. Preserve these distinctions so callers can tell a definitive rejection from an unknown write outcome.

## Naming Conventions

| Item             | Convention                         | Example                   |
| ---------------- | ---------------------------------- | ------------------------- |
| Port interface   | `<Entity>Repository`               | `StoreRepository`         |
| Concrete adapter | `Supabase<Entity>Repository`       | `SupabaseStoreRepository` |
| Injection token  | `<ENTITY>_REPOSITORY` (Symbol)     | `STORE_REPOSITORY`        |
| Row type         | `<Entity>Row` (private to adapter) | `StoreRow`                |
| Mapper method    | `private to<Entity>Model(row)`     | `toStoreModel(row)`       |

## Pagination

Apply ownership or catalog visibility filters and ordering before [offset pagination](src/common/database/supabase-query.helpers.ts). See `findByStoreId` in the [product repository](src/products/repositories/supabase-product.repository.ts) for a stable tie-breaker and filtered count recovery when a page is out of range.

## Module Wiring

[StorePersistenceModule](src/stores/persistence.module.ts) binds the symbol to the existing repository. [StoresModule](src/stores/stores.module.ts) imports it and constructs the use cases. [OrdersModule](src/orders/orders.module.ts) keeps both steps together and exports the placement use case for checkout.

## Error Mapping

The [global exception filter](src/common/filters/global-exception.filter.ts) maps domain errors to HTTP statuses.

| Domain Error         | HTTP Status              |
| -------------------- | ------------------------ |
| `ValidationError`    | 400 Bad Request          |
| `NotFoundError`      | 404 Not Found            |
| `PermissionError`    | 403 Forbidden            |
| `InvariantError`     | 422 Unprocessable Entity |
| `ConcurrencyError`   | 409 Conflict             |
| `QuotaExceededError` | 429 Too Many Requests    |

Let domain errors propagate to the filter. Keep internal failure details out of public responses.

## Row Mapping

Keep feature-specific conversions in the repository. Reuse [order serialization](../../packages/infrastructure/src/database/orders.ts) and [payment serialization](../../packages/infrastructure/src/database/payments.ts) across the API and worker.

- Use `<Entity>Model.fromData()` for reconstitution
- Convert `null` → `undefined` for optional domain fields
- Use helper functions for JSONB parsing (`asRecord`, `asOperatingHours`, etc.)
- Cast enum strings to domain enum types via `as`
- Parse `created_at`/`updated_at` timestamps with `new Date()`
