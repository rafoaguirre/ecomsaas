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

For a private Docker deployment, use the [optional Compose listener](PORTFOLIO_DEMO.md#stripe-test-listener) instead of the workstation commands below. Only one delivery path should forward the same sandbox events.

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
4. Mount Stripe Elements for a payable order only. Both payment forms use [the same approval step](../clients/storefront/src/lib/payment-approval.ts). On Pay Now, check the authenticated attempt, order, items, original shipping fingerprint, totals and live intent. Check the current account and durable cart again just before submitting.
5. A signed webhook or reconciliation verifies the captured amount and currency. The storefront reloads the authenticated order and checks buyer, store, order, intent and paid status before clearing purchased quantities.
6. For lost browser storage, changed shipping details or uncertain setup older than 22 hours, inspect the existing orders and provider records before starting another attempt. Keep unresolved reservations for review.

### Interrupted payments and upgrades

- Use My Orders in the original browser after a lost checkout response. A saved attempt can restore a missing link through the authenticated lookup. A pending purchase needs the same cart lines and the original address. The explicit resume route can only reopen an attached intent. A missing or conflicting lookup leaves the evidence intact.
- A Web Lock serializes final approval across tabs on this browser origin. A confirmation marker survives redirects and lost replies. A definite decline or validation error allows another explicit attempt. A busy or stale form offers a status check. If the outcome remains uncertain, reconcile the original payment before any further charge. Keep other browser tabs on the same client release.
- For older attempts without line identifiers, use **Finish earlier checkout** on a verified paid or fully cancelled order. The app rechecks ownership and the terminal state before removing that checkout link. The current basket stays intact. Never clear all site storage as a payment recovery step.
- Test with a two-store basket. Interrupt the second successful placement response, reload order history and verify the same order and intent. Open one payment in two tabs. Change its quantity and verify both forms close. With an unchanged basket, repeat while a status read is delayed. Confirm one successful payment and one inventory deduction per store, including after signed webhook replay. Test a decline followed by a deliberate retry separately.

### Multi-vendor carts

The storefront supports multi-vendor cart composition, but checkout currently executes one store at a time against `POST /stores/:storeId/checkout`. If a later store hits the checkout request limit, the buyer can finish prepared payments and resume the remaining stores after the cooldown. Platform-level split payouts are deferred until Stripe Connect is introduced.

## 7. Production Considerations (Future)

- **Stripe Connect**: Marketplace commission splitting and vendor payout routing are deferred. When that work starts, vendors will onboard through Stripe Connect and payments will use `transfer_data` or `application_fee_amount`.
- The Stripe gateway uses a stable order-based idempotency key for creation and retrieves the attached intent on retry.
- **Webhook idempotency**: Processed event IDs are already persisted to avoid double-confirming orders.
- **PCI compliance**: Stripe Elements handles card data — it never touches our servers.
