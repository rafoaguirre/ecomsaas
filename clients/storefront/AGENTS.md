# Buyer storefront

- Select the audience before session handling. Keep guest carts, catalog and simulated payments isolated from buyer sessions and Stripe. Allowlist checkout methods and paths. Forward only bearer credentials. Keep responses private and uncached.
- Scope order details by buyer and order ID. Use `buyer_store` for invoices. Keep history loading independent of recovery.
- For new and resumed payments use `confirmPurchase`. Under Web Locks recheck buyer, cart and intent. Require fresh approval. Retry in place only for `card_error` or `validation_error`. Preserve uncertain attempts. Verify receipts server-side before subtracting matching lines once.

For checkout changes run `node --test test/browser/checkout-shipping.test.mjs`.
