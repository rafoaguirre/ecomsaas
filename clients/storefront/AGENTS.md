# Buyer storefront

- Select audience before sessions. Isolate guest carts, catalog and simulated payments from sessions and Stripe. Allowlist checkout methods and paths. Forward only bearer credentials. Use private no-store responses.
- Scope order details by buyer and ID. Use `buyer_store` for invoices. Separate history loading from recovery.
- New and resumed payments use `confirmPurchase`. Under Web Locks recheck buyer, cart and intent. Require fresh approval. Only `card_error` and `validation_error` allow in-place retry. Preserve uncertain attempts.
- Verify payment via GET. Preserve carts without a linked local attempt. Otherwise deduct paid quantities once by matching line ID.

Test checkout with `node --test test/browser/checkout-shipping.test.mjs`.
