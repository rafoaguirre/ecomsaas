# Runtime validation

Zod schemas parse untrusted input for the API. The package depends on domain and Zod. Check [contracts](../contracts/AGENTS.md) side by side without importing them here.

- Compose common fields and value objects into [entity schemas](src/schemas/entities.ts) or [request schemas](src/schemas/dtos.ts). Re-export via `src/schemas/index.ts`. Check the parsed output consumed by [ZodValidationPipe](../../backends/api/src/common/pipes/zod-validation.pipe.ts), especially defaults, trimmed strings and coerced dates.
- [MoneyInputSchema](src/schemas/value-objects.ts) normalizes accepted integers and digit strings to strings. `MoneySchema` expects bigint. Product price validation additionally checks checkout currencies and bounds.
- Keep edit baselines distinct from new input. Previously stored addresses can be incomplete and returned stock can exceed the entry limit. Preserve omitted, cleared and zero values. An inventory change with an expected snapshot must include the original inventory.
- Keep cancellation and recovery snapshots strict and the `shipping`, `resume` and `approve` payloads distinct. A variant in the product model does not imply that order placement accepts a variant ID.

Add accepted and rejected examples in [validation.test.ts](src/schemas/validation.test.ts). Run `pnpm --filter @ecomsaas/validation test` and the affected API route tests.
