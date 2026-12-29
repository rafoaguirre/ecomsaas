# Stripe Integration Guide

This document covers setting up Stripe for local development and testing.

## Prerequisites

- A [Stripe account](https://dashboard.stripe.com/register) (free)
- [Stripe CLI](https://docs.stripe.com/stripe-cli) installed locally (for webhook testing)

## 1. Get Your Test API Keys

1. Go to [Stripe Dashboard → API Keys](https://dashboard.stripe.com/test/apikeys)
2. Make sure you're in **Test mode** (toggle in the top-right)
3. Copy your keys:
   - **Publishable key** (`pk_test_...`) → for the frontend
   - **Secret key** (`sk_test_...`) → for the API backend

## 2. Configure Environment Variables

### Backend API (`backends/api/.env`)

```env
STRIPE_SECRET_KEY=sk_test_YOUR_SECRET_KEY_HERE
STRIPE_WEBHOOK_SECRET=whsec_YOUR_WEBHOOK_SECRET_HERE
```

### Storefront (`clients/storefront/.env.local`)

```env
NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY=pk_test_YOUR_PUBLISHABLE_KEY_HERE
```

## 3. Set Up Webhook Forwarding (Local Dev)

Stripe needs to reach your local server to deliver webhook events (e.g., `payment_intent.succeeded`).

The [Portainer test listener](PORTFOLIO_DEMO.md#stripe-test-listener) handles signing and forwarding automatically from the sandbox credentials. Skip the following local CLI steps for this stack. Only one delivery path should forward the same sandbox events.

### Install Stripe CLI

```bash
# macOS
brew install stripe/stripe-cli/stripe

# Or download from https://docs.stripe.com/stripe-cli
```

### Login and forward webhooks

```bash
# One-time login
stripe login

# Forward webhooks to your local API
stripe listen --forward-to http://localhost:3000/api/v1/webhooks/stripe
```

The CLI will output a webhook signing secret (`whsec_...`). Copy this into your `STRIPE_WEBHOOK_SECRET` env var and restart the API.

## 4. Test Cards

Stripe provides test card numbers for different scenarios:

| Card Number           | Scenario                 |
| --------------------- | ------------------------ |
| `4242 4242 4242 4242` | Successful payment       |
| `4000 0000 0000 3220` | 3D Secure authentication |
| `4000 0000 0000 9995` | Declined (insufficient)  |
| `4000 0000 0000 0002` | Declined (generic)       |

For all test cards:

- **Expiry**: Any future date (e.g., `12/34`)
- **CVC**: Any 3 digits (e.g., `123`)
- **ZIP**: Any 5 digits (e.g., `12345`)

Full list: [Stripe Testing Docs](https://docs.stripe.com/testing)

## 5. Testing the Checkout Flow

1. Start the API: `pnpm -F @ecomsaas/api dev`
2. Start the storefront: `pnpm -F @ecomsaas/storefront dev`
3. Start Stripe CLI webhook forwarding (see step 3)
4. Browse products, add items to cart
5. Go to checkout → fill shipping → pay with test card `4242 4242 4242 4242`
6. Verify:
   - Payment shows in [Stripe Dashboard → Payments](https://dashboard.stripe.com/test/payments)
   - Webhook event appears in the Stripe CLI output
   - Order status transitions to `CONFIRMED` in the database

## 6. Architecture Overview

```
┌─────────────────┐     ┌──────────────────┐     ┌─────────────────┐
│   Storefront     │     │    NestJS API     │     │     Stripe      │
│   (Next.js)      │     │                  │     │                 │
│                  │     │                  │     │                 │
│  Checkout Page   │────▶│  POST /checkout  │────▶│  PaymentIntent  │
│  Stripe Elements │◀────│  (client_secret) │◀────│  (created)      │
│                  │     │                  │     │                 │
│  confirmPayment()│────▶│                  │────▶│  Process card   │
│                  │     │                  │     │                 │
│                  │     │  POST /webhooks/ │◀────│  Webhook event  │
│                  │     │  stripe          │     │  (pi.succeeded) │
│                  │     │                  │     │                 │
│                  │     │  ConfirmOrder    │     │                 │
│                  │     │  use case runs   │     │                 │
└─────────────────┘     └──────────────────┘     └─────────────────┘
```

### Flow

1. Send a stable UUID `attemptId` per store to `POST /stores/:storeId/checkout`. Retry with identical purchase inputs. The browser stores product IDs, quantities and identifiers, without shipping details or payment secrets.
2. After a lost reply, use `GET /api/v1/stores/:storeId/checkout/:attemptId` to find the authenticated buyer’s order ID. The lookup does not reserve inventory. An in-flight submission may still commit after a 404. Retry the same attempt and inputs.
3. The API binds the order to the buyer, store and attempt. It checks the purchase fingerprint, reuses an attached intent or creates one with a stable provider key, then commits the link and ledger entry together.
4. Mount Stripe Elements for a payable order only. Both payment forms use [the same approval step](../clients/storefront/src/lib/payment-approval.ts). On Pay Now, check the authenticated attempt, order, items, current shipping fingerprint, totals and live intent. Check the current account and durable cart again just before submitting.
5. A signed webhook or reconciliation verifies the captured amount and currency. The storefront reloads the authenticated order and checks buyer, store, order, intent and paid status before clearing purchased quantities.
6. For lost browser storage, sign back in and use **My Orders → Review payment**. Review the saved items, amount and current shipping address. Resolve any existing reservation before starting another checkout.

### Correct shipping on an unpaid order

In the private storefront, open **My Orders**, select the order and choose **Resume checkout → Edit shipping address**. Check the recipient and destination against the current address. Choose **Keep current address** to discard the draft or **Save shipping address** to update only the order shown. Check the new address before continuing to payment. A lost response requires reloading that order to see which address was saved.

The authenticated recovery route accepts `shipping` mode for a pending, unexpired shipping reservation with a matching unpaid intent awaiting a payment method. The API reconstructs the purchase from stored items and verifies the payment with Stripe. The [database operation](../supabase/migrations/20261225000001_checkout_shipping.sql) rechecks the current purchase, stock evidence, ledger, approvals and cancellation claims under lock. It updates the recipient, address, purchase fingerprint and modification time. Saving creates no charge or additional reservation. Stale payment forms must reopen the order. If the payment is uncertain, verify its status before retrying.

If two older unpaid orders already reserve the same quantities at this store, shipping changes pause for review. Check both orders and resolve the extra reservation through [buyer cancellation](#buyer-cancellation-and-support) when eligible.

### Interrupted payments and upgrades

Apply migrations through `20261229000002_commerce_readiness.sql` before the API and worker. Check `public.backend_ready_20261229()` under the service role. Release the storefront after the API, then reload open checkout tabs. Roll back compatible images together and retain the schema and earlier readiness checks. Keep the service-only `checkout_conflicts` records on rollback. Older placement callers honor recorded refusals and block concurrent duplicates. Only the upgraded backend records new refusals durably.

- **Original browser.** A saved attempt can restore a missing link through the authenticated lookup. The saved purchase needs the original cart lines and the current confirmed address. Conflicting or malformed evidence blocks approval.
- **New device or cleared storage.** Open the original order. The authenticated order read provides the review details. Only **Continue to payment** requests the existing intent through `POST /api/v1/stores/:storeId/checkout/:orderId/recover` in `resume` mode. It cannot create an order, reserve stock or replace an intent. No cart quantities are inferred from the order.
- **Interrupted return.** The confirmation page keeps only order and intent identifiers as hints. The server removes the provider query extras before rendering. Exclude query strings from upstream access logs. A matching authenticated paid order can display a receipt without a local link. Only a matching browser receipt permits cart cleanup. If the redirect never arrives, use My Orders.
- **Rejected checkout.** The checkout notice points to an earlier order. Its stock may already have been released. Choose **Review existing order** or open the original purchase in **My Orders**. Review its saved address, items and total before resuming. A rejected attempt can locate that purchase but cannot claim its cart receipt. Once the order is paid or fully cancelled, choose **Allow a new purchase** only to order again. This clears just the rejected link on this browser. A fresh checkout still requires a separate review and payment.
- **Status changes during review.** If checkout verifies payment or cancellation while the order page still shows a pending payment, the page refreshes. It keeps the checkout link and hides actions until the summary matches the verified result. If the pending label remains, reload the order and check again before buying.
- **Multiple devices.** The database rejects a different attempt with the same buyer, store and purchase fingerprint while the earlier purchase is unresolved. The shipping guard also compares product quantities across addresses. Each Pay Now click uses `approve` mode to check the live intent, ledger, reservation and cancellation state. A two-minute claim blocks a second device. A definite decline allows the same form to exchange its in-memory approval for a fresh check. After a lost reply, wait two minutes, reopen the order and check again. The timeout alone never proves a payment failed.
- **Interrupted authentication.** If Stripe asks for a payment method again, reopen the order after reconciliation returns it to pending. Resume and Pay recheck the live intent. An active approval still blocks a second submission, and incomplete or conflicting payment records require review.
- **Review required.** An unattached setup stops accepting placement retries at 22 hours. Attached orders stop accepting payment at the default stale-order age of 72 hours. Neither limit releases stock. For a missing attachment, conflicting totals, unresolved provider progress or an expired reservation, check the order and provider record before proceeding. A signed receipt or reconciliation remains authoritative.
- A Web Lock serializes final approval across tabs on this browser origin. A confirmation marker survives redirects and lost replies. A definite decline or validation error allows another explicit attempt. A busy or stale form offers a status check. If the outcome remains uncertain, reconcile the original payment before any further charge. Keep other browser tabs on the same client release.
- For older attempts without line identifiers, use **Finish earlier checkout** on a verified paid or fully cancelled order. The app rechecks ownership and the terminal state before removing that checkout link. The current basket stays intact. Never clear all site storage as a payment recovery step.
- Test in a separate browser profile signed in as the same buyer. Open the same pending order in both profiles. Confirm that competing Pay actions yield one approval, the return verifies only the correct account and the second profile’s cart remains intact.
- Test with a two-store basket. Interrupt the second successful placement response, reload order history and verify the same order and intent. Open one payment in two tabs. Change its quantity and verify both forms close. With an unchanged basket, repeat while a status read is delayed. Confirm one successful payment and one inventory deduction per store, including after signed webhook replay. Test a decline followed by a deliberate retry separately.

Keep the [loading screen](<../clients/storefront/src/app/orders/(history)/loading.tsx>) scoped to My Orders. Sharing its Suspense boundary with order detail can leave a pending summary visible after a refresh. The [browser tests](../test/browser/checkout-shipping.test.mjs) check that both payment and cancellation update the summary before the buyer can clear the rejected attempt.

### Private checkout acceptance

**M2 passed in Stripe test mode.** In the private deployment, concurrent browser tabs rejected a stale address change. Payment approval blocked further edits. A signed success settled an order without a browser return. Replaying the event later left one paid ledger entry and one stock deduction. Cancellation in a second tab refreshed the stale page and returned inventory once. Clearing a refused attempt preserved the cart. Signed-out, unrelated buyer, vendor and guest checks preserved access boundaries.

For two stores, a test fixture restored the interrupted cart and attempt state in the authenticated browser. The browser dropped a successful retry response, simulated a gateway timeout and delayed a status read. Reload preserved the unpaid line and reused its order and payment intent. The first store stayed paid. The original webhook arrived normally. Only the replay was delayed. Provider ambiguity and overlapping legacy reservations were exercised in isolation. No shared provider outage was induced. Transactional email remains a separate acceptance item.

**Repeatable checks**

Use disposable buyers, tracked products and Stripe test mode in an approved private environment. Keep credentials, addresses and provider payloads out of release evidence.

| Exercise                                                                                                                                     | Expected result                                                                                                                                     |
| -------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Open one order in two tabs. Save a correction in one, then try to save or pay from the stale review. Repeat with the payment approval first. | The stale review stops. An active approval blocks corrections. Reload shows the committed destination.                                              |
| Try to edit one of two older reservations for the same basket at different destinations.                                                     | Both orders and addresses stay unchanged. No approval or inventory change occurs.                                                                   |
| Lose a reply, retry on a second device and resolve the original order. Retry the refused attempt.                                            | Only the original reservation is recoverable. No new order or charge occurs. The second cart stays intact.                                          |
| Pay one store and lose the next store’s response. Reload and resume that purchase.                                                           | Only unpaid items remain. The retry reuses the second reservation and intent. The first order and its shipping stay unchanged.                      |
| Interrupt a redirect or simulate a provider timeout. Delay and replay the signed success event.                                              | An uncertain result stays on hold. Confirmation verifies the same payment. Count one paid ledger entry and one stock deduction per completed order. |
| Reopen with cleared storage, switch buyers and retry from the guest site.                                                                    | Only the original buyer can review or change shipping. Unrelated carts stay intact. Guest checkout remains simulated.                               |

### Buyer cancellation and support

In the private storefront, open **My Orders**, select the store and order reference, then choose **Cancel reservation**. Review the reference and confirm, or choose **Keep order**. A cancellation affects one reservation. It preserves the cart, other stores and paid orders. A completed cancellation is final. Reload the order after a lost reply before starting a new checkout.

The authenticated `POST /api/v1/stores/:storeId/checkout/:orderId/cancel` route accepts the original intent ID, fingerprint, amount and currency. The API derives identity from the session. It checks the ledger and inventory under lock, then checks the same [Stripe PaymentIntent](https://docs.stripe.com/api/payment_intents/cancel). Only an unpaid intent awaiting a payment method with zero received and zero capturable can be sent for cancellation. An existing confirmed cancellation can finish a previously interrupted release. A durable claim blocks new approvals. Buyer cancellation and scheduled cleanup use the same final transaction. It restores recorded quantities once, updates the order and records one cancellation event. If reconciliation already recorded the cancellation, the transaction reuses that event.

Provider polling checks the attached intent and its order reference. If a delayed webhook arrives before attachment, the database rejects any attempt to link an intent already recorded for a different order or store. Missing or contradictory references and inconsistent cancellation evidence put an unresolved payment in `REVIEW_REQUIRED`. The review entry uses the order total for context and does not count as money received. Keep the reservation on hold and verify the original provider record. Only a matching verified payment can lift the hold automatically. Escalate other outcomes for manual review. An attached payment without a verifiable checkout history cannot use the direct-order cleanup path.

| Observation                                         | Buyer and support action                                                                                                                                                                                                                                                     |
| --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Approval in progress                                | Wait two minutes and reload. Verify the original payment before retrying.                                                                                                                                                                                                    |
| Paid, captured or processing                        | Do not pay again or release stock. Check the signed event or reconciliation result against the order, intent, amount and currency. A confirmed purchase follows fulfillment or a separate refund process.                                                                    |
| Expired payment window                              | Expiry alone never authorizes release. A matching attached unpaid intent can still be cancelled. For a missing attachment or unknown result, escalate for provider and inventory review.                                                                                     |
| Timeout or lost reply                               | Reload the same order. If still eligible, retry cancellation for that order. The API rechecks Stripe and uses the [same cancellation key](https://docs.stripe.com/api/idempotent_requests). Keep the claim and inventory reserved while the result is uncertain.             |
| Conflicting records or missing reservation evidence | Give support the store and order reference only. Verify ownership privately, compare the original provider record, ledger and recorded deductions, and escalate unresolved discrepancies. Never edit balances, delete claims or create a replacement charge to clear a hold. |

For release verification, use a disposable purchase. Race a Pay approval against cancellation from a second session. Replay the cancellation after a lost reply, once with scheduled cleanup first and once with reconciliation first. Check for exactly one cancellation event in the payment history. Confirm one terminal result, one stock adjustment and unchanged unrelated orders. Verify the guest site cannot submit the request.

### Multi-vendor carts

The storefront supports multi-vendor cart composition, but checkout currently executes one store at a time against `POST /stores/:storeId/checkout`. A rate limit or lost response at a later store stops further placements. The buyer can finish prepared payments, check My Orders for the missing response and resume remaining stores after any cooldown. Platform-level split payouts are deferred until Stripe Connect is introduced.

## 7. Production Considerations (Future)

- **Stripe Connect**: Marketplace commission splitting and vendor payout routing are deferred. When that work starts, vendors will onboard through Stripe Connect and payments will use `transfer_data` or `application_fee_amount`.
- The Stripe gateway uses a stable order-based idempotency key for creation and retrieves the attached intent on retry.
- **Webhook idempotency**: Processed event IDs are already persisted to avoid double-confirming orders.
- **PCI compliance**: Stripe Elements handles card data — it never touches our servers.
