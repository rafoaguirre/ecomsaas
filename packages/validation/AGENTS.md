# API input schemas

Check parsed Zod output against DTOs without importing contracts. Test accepted and rejected inputs in `src/schemas/validation.test.ts`.

- `MoneyInputSchema` normalizes integers and digit strings to strings. `MoneySchema` expects bigint. Product prices also obey checkout limits.
- Distinguish omitted, cleared and zero values. Require original inventory for stock edits with an expected snapshot. Allow historical addresses and returned stock outside new input limits in baselines.
- Keep checkout cancellation and recovery snapshots strict. Separate shipping, resume and approval payloads. Order placement rejects variant IDs.
