# Checkout and Stripe webhooks

Follow the [API guide](../../AGENTS.md). Start at [CheckoutController](checkout.controller.ts) and [CheckoutService](checkout.service.ts). Preserve buyer-scoped lookup, private no-store responses and route-specific throttles.

## Decide which operation is safe

- **Create or retry** uses `StartCheckout`. The order ID derives from buyer, store and attempt. The purchase fingerprint excludes the attempt ID and uses the parsed body. Keep [address schema field order](../../../../packages/validation/src/schemas/value-objects.ts) aligned with the [storefront fingerprint](../../../../clients/storefront/src/lib/checkout-request.ts). Reuse the provider idempotency key and attached intent. A lookup returning `conflictOrderId` is a link for review only.
- **Resume** via `/resume` validates the original request and existing order. **Recover** via `/recover` takes a payment snapshot. [RecoverCheckout](../../../../packages/application/src/use-cases/orders/RecoverCheckout.ts) can inspect the attached intent, claim one approval or correct reviewed unpaid shipping. Neither route may create a replacement order or intent. Keep the locked recheck in [payment persistence](supabase-payment.repository.ts) after the external read.
- **Cancel** uses the buyer cancellation claim and the original intent. Uncertain provider state must leave stock reserved. Check the [worker](../../../worker/AGENTS.md) cleanup and reconciliation paths too.
- **Webhook** verification requires the original bytes and signature in [the Stripe gateway](stripe-payment.gateway.ts). Let `HandlePaymentEvent` deduplicate verified events and record completion only after processing. Preserve retries on transient errors.

Run `pnpm --filter @ecomsaas/api test src/checkout` and `node --test test/db/payment-recovery.test.mjs test/db/payment-upgrade.test.mjs`. Check the [private checkout scenarios](../../../../docs/STRIPE_SETUP.md#private-checkout-acceptance) for affected flows. The idempotency DB specs are skipped by default. The separate API `test:db` script writes to the configured Supabase project and requires an isolated test target.
