# Checkout and webhooks

- Scope attempts to buyer and store. Fingerprint parsed purchases without attempt ID. Match storefront address field order. Reuse Stripe idempotency keys. Conflicts require review.
- `/resume` checks the original request. `/recover` checks a snapshot. Never replace orders or intents. After provider reads, recheck under lock before claiming one approval or editing unpaid shipping. Keep stock reserved on uncertainty.
- Verify signatures on raw bytes. Deduplicate events and record completion only after processing succeeds.

Test `src/checkout`, HTTP specs `orders health` and `node --test test/db/payment-*.test.mjs`. Opt-in API `test:db` writes to Supabase. Use an isolated project.
