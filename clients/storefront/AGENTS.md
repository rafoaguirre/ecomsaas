# Buyer storefront

This Next.js App Router app serves the private shop and the optional [public demo](../../docs/PUBLIC_PORTFOLIO.md). [Middleware](src/middleware.ts) selects the audience before session handling. Keep guest browsing, cart and simulated completion separate from buyer sessions and Stripe. Preserve the [portfolio gateway](src/lib/portfolio/gateway.ts) allowlist. Guest pages receive the restricted catalog without session cookies, private settings or Stripe initialization.

## Follow the data

- [Server catalog reads](src/lib/api.ts) use the internal API for private traffic. Distinguish a missing listing from a temporary failure. Preserve the current page when retrying. Use [shared image policy](../../packages/api-client/src/catalog-image.ts) for fresh and persisted items. Keep [404 navigation](src/app/layout.tsx) usable before browser settings mount.
- Browser checkout uses the same-origin `src/app/api/v1/[...path]/route.ts`. Keep its method and path allowlist, bearer-only forwarding, sanitized support ID and private no-store responses. Keep the internal API origin server-side.
- [Order detail and invoices](src/lib/order-query.ts) query Supabase directly. Scope by order and buyer, and use `buyer_store` for invoice details. Keep list loading in `src/app/orders/(history)` so recovery controls remain independent.

## Before changing checkout

- [Cart scope](src/lib/cart-scope.ts) distinguishes unknown, guest and buyer. Preserve [Web Locks and account checks](src/lib/checkout-access.ts) across async work. Bind attempts to the buyer and store. A conflict links to review and must never trigger a new purchase.
- Use [confirmPurchase](src/lib/payment-approval.ts) for new and resumed Pay actions. Recheck the order, basket, intent and fresh [API approval](../../backends/api/src/checkout/AGENTS.md). The [payment form](src/components/payment-form.tsx) permits an in-place retry for `card_error` and `validation_error`. Preserve unresolved attempts for verification after any uncertain submission.
- Keep receipt verification read-only on the server. A [return URL](src/lib/payment-return.ts) alone cannot prove payment. [Reconciliation](src/lib/checkout-receipt.ts) subtracts matching purchased lines once and preserves unrelated cart changes.

Run `pnpm --filter @ecomsaas/storefront test`. After building both clients, run `node --test test/browser/checkout-shipping.test.mjs test/browser/storefront-images.test.mjs test/browser/pagination.test.mjs` as applicable. For audience changes also run `node --test scripts/ops/tests/portfolio.test.mjs`.
