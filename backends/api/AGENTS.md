# NestJS API

The API is a single deployable application. [main.ts](src/main.ts) resolves secrets before importing [AppModule](src/app.module.ts). Preserve the production and Cloud Run schema check before listening, the raw body for Stripe signatures and the shutdown hooks.

## Trace a request

1. Start at the controller. Check the [checkout](src/checkout/AGENTS.md), [orders](src/orders/AGENTS.md) or [products](src/products/AGENTS.md) guide for those routes. Keep DTOs in [contracts](../../packages/contracts/AGENTS.md) and use [ZodValidationPipe](src/common/pipes/zod-validation.pipe.ts) for schema-backed inputs. Preserve its sanitized field errors.
2. On protected commerce routes, [verify the bearer token](src/auth/guards/supabase-auth.guard.ts) and read the role from `app_metadata`. The database client is privileged. Use [OwnershipVerifier](src/common/authorization/ownership-verifier.ts) for store and order access. Checkout binds the signed-in buyer to the specific store and attempt.
3. Wire use cases and tokens in the feature module. Follow the [repository conventions](REPOSITORY_CONVENTIONS.md) and map domain objects into the appropriate public or private response. Let [GlobalExceptionFilter](src/common/filters/global-exception.filter.ts) handle domain errors.

## Changes that cross modules

- Keep [onboarding](src/onboarding/onboarding.service.ts) distinct from creating another store. [Settings edits](src/stores/repositories/supabase-store.repository.ts) compare changed fields under lock. Publishing a full address depends on the reviewed address. Editing an address also checks visibility. The [public mapper](src/stores/dto/store.mapper.ts) includes street and postal fields only for `showFullAddress === true`. The guest catalog stays locality-only.
- Keep the [health probe](src/health/health.controller.ts) limit local to that route. Share only in-flight checks. Preserve per-route, client and policy expiry in [rate-limit storage](src/common/rate-limit-storage.ts). Keep the restricted [portfolio controller](src/portfolio/portfolio.controller.ts) separate from private resources.
- [Internal jobs](src/internal-jobs/internal-jobs.controller.ts) use `AutomationInvokerGuard` and either dispatch or execute directly. [OrderEmailRelay](src/email/order-email-relay.ts) claims committed outbox events. Check [worker ownership](../worker/AGENTS.md) before changing either queue.

Run `pnpm --filter @ecomsaas/api test` for source specs. HTTP tests under `test/e2e` require `pnpm --filter @ecomsaas/api test:e2e`. Also check [Supabase](../../supabase/AGENTS.md) for changes to queries, grants or RPCs.
