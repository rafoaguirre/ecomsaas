# Use cases and ports

- `PlaceOrder` prices active catalog items and reserves stock atomically with placement. `CompleteOnboarding` commits the first store and completion marker together.
- Only `StartCheckout` handles setup. `RecoverCheckout` can claim one approval or correct unpaid shipping but cannot place orders or create intents. Separate cancellation claims from provider I/O and completion. Preserve reservations on uncertainty.
- Preserve typed results, recovery outcomes and thrown transient webhook errors so callers can retry. Check both API and worker adapters when changing ports.

Test competing writes and replay with port doubles. Exercise recovery through the API's `checkout.service.spec.ts`.
