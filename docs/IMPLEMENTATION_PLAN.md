# Implementation Plan

> The [M1 test release](M1_RELEASE_PROOF.md) and [M1.5 portfolio demo](PUBLIC_PORTFOLIO.md#milestone-verification) passed. [M2 checkout acceptance](STRIPE_SETUP.md#private-checkout-acceptance) passed. [M3 local demo acceptance](COMMERCE_BENCHMARKS.md#local-demo-acceptance) passed. M4 is active. Transactional order email verification remains deferred.
>
> **Original Start Date:** January 22, 2026
>
> **Roadmap Rebaseline:** December 4, 2026. Milestones M1–M4 below replace the historical 30–33 week estimate. Dates will be estimated from available capacity and milestone results.

The [active milestones](#active-delivery-milestones) include the M1.5 portfolio demonstration between M1 and M2. The numbered phases retain the implementation inventory and longer-term backlog. A checked code deliverable records implementation. Deployment verification and deferred work have separate entries.

## Deployment branch verification (December 2026)

The deployment branch includes fixes for Terraform secret identities, GitHub
OIDC trust and CI promotion, domain/TLS routing, runtime dependency packaging,
Portainer Redis wiring, payment-recovery transactions, and notification lease
recovery. Regression coverage includes application failure paths, PostgreSQL
recovery and permissions, [store conflicts over PostgREST](../test/db/cli-install.sh), Terraform wiring, and image-publication ordering.
Actual API and worker images have been started and exercised, including HTTP
startup, Redis-backed consumption, restart, and duplicate-delivery paths using
synthetic external-service credentials. Terraform validation and PostgreSQL
upgrade/rollback compatibility regressions also passed. Apply the pending
migrations through `20261229000002` using the [pinned CLI](../README.md#database-setup) before the updated backend images, with producers paused
and consumers drained as described in the [upgrade runbook](../infra/terraform/README.md#backend-upgrade-and-rollback).
Live GCP IAM, domain ownership, certificate activation, provider integrations,
and capacity remain environment validation work. Local image checks do not
establish those results. PR checks must pass for the proposed merge commit.

### Release checks outside the local demo

- [ ] Verify [scheduled collection](../infra/monitoring/README.md) within the approved resource budget on the target deployment. Exercise missing, stale and recovered worker samples.
- [ ] Measure complete checkout window coverage and collection cost on that deployment. Confirm a matching incident and recovery at the [approved operator destination](../infra/monitoring/STACK.md#alerting-and-verification).
- [ ] Before making scale claims, measure sustained throughput, errors and tail latency with representative network, authentication, database concurrency and payment-provider timing.

## Active delivery milestones

Use the [Portainer test stack](PORTAINER_DEPLOYMENT.md) for private commerce verification. The opt-in demo uses the same stack and a separate hostname.
Keep one product slice active alongside release and observability work. The GCP
demo and scale reference require separate validation if selected. See the
[deployment profiles](../infra/terraform/README.md#deployment-profiles-and-costs) for costs and service limits.

### M0 — Stabilize the deployment branch

**M0 is complete.** M1 records the deployment evidence.

- [x] Keep mismatched captures in review and block fulfillment until the provider receipt matches.
- [x] Restore only recorded inventory deductions once, paginate low-stock alerts and continue after a store fails.
- [x] Reject unknown IAM profiles, require a dashboard password in every environment and check the backend schema before serving hosted traffic.
- [x] Verify all migrations on a clean database, including customer and vendor signup.
- [x] Gate automatic demo rollout, support publishing a first image and document the [native Cloud Run deployment](../infra/terraform/README.md#first-demo-deployment).

### M1 — Release proof and documentation baseline

**M1 is complete for the test release.** See the [release and recovery record](M1_RELEASE_PROOF.md). Transactional email verification is deferred.

**Outcome:** One selected environment has a reproducible release and recovery procedure.

- [x] Validate build, types, lint, unit/API tests, deployment regressions, actual container startup, and historical database upgrade contracts for the reviewed deployment changes.
- [x] Reconcile the project overview, architecture, decisions, and implementation inventory with current code and replace the stale calendar with M1–M4.
- [x] Apply the [account role policy](../packages/domain/src/commerce-roles.ts) before vendor onboarding and checkout. Test denied creation requests, direct visits and refreshes with the wrong account. Repeat the [auth checklist](SUPABASE_AUTH.md) in the selected release environment.
- [x] Route Next.js server requests over the [private Compose network](../docker-compose.portainer.yml) and check the rendered storefront catalog in the [release verification](../scripts/ops/release_portainer.py).
- [x] Pass release CI and record the tested schema version, immutable image identities and queue configuration. The isolated restore verified the migration ledger through `20261213000001`.
- [x] Rehearse backup/restore and a supported rollback in a disposable environment. Retain the additive recovery schema; earlier unversioned JSON notification clients require patched v2 images.
- [x] Verify the selected deployment, scheduled reconciliation, Stripe sandbox payment and signed webhook processing.
- [ ] Verify delivery of order and status emails, retries and deduplication with an approved test sender. **Deferred outside M1.**
- [x] Run one browser journey from customer checkout through vendor fulfillment and order tracking, and record the known limitations.
- [x] Verify HTTPS, release identity, application health and Stripe test configuration. Keep environment details and cost assumptions in the private record.
- [x] Document the [repeatable demo and release evidence](M1_RELEASE_PROOF.md) alongside the runbook.

For the **GCP demo**, keep `GCP_DEMO_AUTO_DEPLOY` unset during bootstrap and schema upgrades.
After successful CI on current main, use `publish-only` to prepare the initial image.
Apply the schema before starting the service. Use `deploy` for later releases or
explicitly opt in to automatic deployment after a verified first rollout.

**Exit criteria:** The selected environment serves the recorded release, completes
the browser and automation smoke scenarios, and has a rehearsed recovery target.
An untested scale deployment is described as a reference, without capacity claims.

### M1.5 — Portfolio demonstration

**Complete.** The [guest storefront](PUBLIC_PORTFOLIO.md#milestone-verification) serves a simulated checkout. The full buyer flow, sandbox payments and vendor tools remain private.

- [x] Provide an [opt-in test catalog](PORTFOLIO_DEMO.md) with original product illustrations, storefront covers and vendor inventory previews.
- [x] Exercise browsing and private fulfillment with synthetic data. Record the [walkthrough](media/commerce-demo.mp4) and show the [vendor inventory and shipping workflow](../README.md#vendor-experience).
- [x] Check import isolation, replay and rollback, and exercise the integrated test listener and signing-secret rotation with an offline fixture.
- [x] Supply runtime configuration to both web apps, use a same-origin checkout route and provide an optional [Cloudflare Tunnel profile](PORTAINER_DEPLOYMENT.md#optional-cloudflare-tunnel).
- [x] Test anonymous Access denial, explicit public storefront verification, listener reconnects and delivery failure recovery with isolated fixtures.
- [x] Restrict external catalog images to [runtime-approved origins](PORTAINER_DEPLOYMENT.md#storefront-image-origins), authenticate development Redis and limit published development Redis and backend-only API ports to loopback.
- [x] Verify Access, app-specific redirects and signed-out denial for both private apps. Keep first-time email placement in a fresh mailbox and transactional order delivery as separate follow-ups.
- [x] Confirm the three-shop catalog on the private deployment and a sandbox payment through the Compose listener. Keep identities, credentials and deployment details private.
- [x] Reuse the storefront for the [guest demo](PUBLIC_PORTFOLIO.md). Restrict catalog reads, enforce Access on the private applications and verify the cart, limits and simulated checkout with [offline tests](../scripts/ops/tests/portfolio.test.mjs).
- [x] Update audited dependencies and align the private API, worker and queue dashboard. Rehearse pending and delayed jobs in both directions using disposable Redis. See the [upgrade checklist](PORTAINER_DEPLOYMENT.md#queue-upgrade-and-rollback) and [queue smoke test](../scripts/ops/fixtures/queue-smoke.mjs).
- [x] Rehearse migration and recovery in isolation. Verify public browsing, Turnstile, rate limits and simulated multi-store checkout. Recheck both private sites, signup and password recovery. Exclude the public hostname from Auth redirects. See the [M3 measurements](COMMERCE_BENCHMARKS.md#local-demo-acceptance) for the local workload.

### M2 — Durable, resumable checkout

**Status** Complete for private test-mode checkout. An attempt identifies one buyer, store and basket. Each store is paid independently.

- [x] Isolate guest and buyer carts in the storefront. Move reviewed guest items only into an empty buyer cart under the checkout lock. Older shared carts must be rebuilt. Check My Orders first and preserve earlier recovery records.
- [x] Keep shipping drafts in memory during checkout and confirm the address before placement. New checkout details never overwrite an existing reservation.
- [x] Verify saved lines against authenticated orders and persist receipt consumption with cart updates. Inline and return-page status checks are read-only and link verified order references. See `clients/storefront/src/lib/checkout-receipt.ts` and `components/payment-check.tsx`.
- [x] Allow verified orders to load when signup left the buyer name blank. The order label falls back to “Customer” without changing the profile or shipping recipient. Profile reads return an empty string until an explicit nonblank name update.
- [x] Reuse a persisted browser attempt on retry. Derive a buyer- and store-scoped order ID, check the purchase fingerprint and recover the attached provider intent.
- [x] Use stable provider keys, atomic intent and ledger attachment, and authenticated payment verification before removing paid quantities from the cart.
- [x] Move checkout and normalized webhook handling into application use cases. Batch product reads and share checkout response types.
- [x] Show fulfillment and payment separately in buyer and vendor history. The printable invoice displays the payment status. When a browser attempt exists, require the matching buyer, store, attempt, cart lines and shipping to resume it from My Orders. A paid return can verify the receipt without another payment submission.
- [x] Exercise interrupted same-browser checkout locally with Stripe test mode. The stock API handled a decline and retry, signed success delivery, duplicate delivery, delayed delivery and fulfillment. One paid ledger entry and one stock deduction were observed per completed order. Deploy the API with `POST /api/v1/stores/:storeId/checkout/:orderId/resume` before the matching storefront. The resume route requires an existing order and attached intent.
- [x] Close stale payment forms and recheck each approval against the current buyer, reservation, persisted basket and Stripe intent in [payment-approval.ts](../clients/storefront/src/lib/payment-approval.ts). Clear abandoned shipping drafts even when the last line disappears from Review.
- [x] Repair missing checkout links after a lost response or interrupted storage write through the authenticated attempt lookup. Allow explicit retirement of verified terminal records without line identifiers. See [checkout-repair.ts](../clients/storefront/src/lib/checkout-repair.ts) and [recovery checks](STRIPE_SETUP.md#interrupted-payments-and-upgrades).
- [x] Recover a pending reservation from My Orders after browser storage loss. [RecoverCheckout](../packages/application/src/use-cases/orders/RecoverCheckout.ts) verifies the owner, store, purchase and attached intent. [Order recovery](../clients/storefront/src/lib/order-recovery.ts) requires explicit review and preserves unrelated cart lines.
- [x] Verify interrupted redirects using the authenticated order and matching payment ID. Keep expired, unresolved or conflicting attempts out of payment submission. [Recovery checks](STRIPE_SETUP.md#interrupted-payments-and-upgrades) document the review path.
- [x] Serialize identical open purchases and competing approvals across devices with [database checks](../supabase/migrations/20261220000001_checkout_recovery.sql). Cover replay, cross-account isolation, missing storage, interrupted authentication followed by a verified retry, and provider ambiguity in [storefront](../clients/storefront/src/lib/checkout.test.ts), [API](../backends/api/src/checkout/checkout.service.spec.ts) and [database](../test/db/payment-recovery.test.mjs) tests.
- [x] Let a buyer [cancel a verified unpaid reservation](../packages/application/src/use-cases/orders/CancelCheckout.ts) from My Orders. Serialize against approval and release recorded stock once. Cover conflicting provider identity, lost replies, worker and buyer retries in either order, and rollback. Document [support for expired and uncertain payments](STRIPE_SETUP.md#buyer-cancellation-and-support).
- [x] [Review shipping corrections](STRIPE_SETUP.md#correct-shipping-on-an-unpaid-order) on one eligible unpaid order. Protect the existing reservation and intent across devices. Block shipping edits that collide with older open orders. Direct a rejected attempt to the earlier order without assuming an active reservation. Refresh a stale order summary before allowing the buyer to clear a paid or cancelled checkout link. Require a fresh attempt for another purchase. Preserve earlier payments and stop on a lost response from a later store. See the [browser regressions](../test/browser/checkout-shipping.test.mjs) and [database guards](../supabase/migrations/20261225000001_checkout_shipping.sql).
- [x] [Verify private checkout](STRIPE_SETUP.md#private-checkout-acceptance) with concurrent tabs, a lost later-store reply, interrupted return, delayed replay and cross-user isolation. Test ambiguous provider results and legacy overlap in isolation.

**Exit criteria** A retry of the same purchase preserves paid stores and creates no extra reservations, orders or payments across the supported failure cases.

### M3 — Operational visibility and measured performance

**M3 passed for the [local demo](COMMERCE_BENCHMARKS.md#local-demo-acceptance) on December 28, 2026.** Acceptance used a disposable environment, a test alert receiver and simulated payments. Hosted monitoring and capacity remain [separate release checks](#release-checks-outside-the-local-demo).

- [x] Bound concurrent [dependency probes](../backends/api/src/health/health.controller.ts) and report sanitized failure and recovery transitions.
- [x] Give [health checks](PORTAINER_DEPLOYMENT.md#health-diagnostics) a separate per-client limit, share overlapping probes and verify [independent recovery](../backends/api/test/e2e/health.e2e.spec.ts) for health and checkout.
- [x] Limit [order email claims and redispatch](../supabase/migrations/20261226000001_email_retry_limits.sql), [hold uncertain receipts and reuse provider keys](../packages/infrastructure/src/email/EmailJobHandlers.test.ts). Document [failed-job retention and recovery](PORTAINER_DEPLOYMENT.md#order-email-holds).
- [x] Check [linked migration history](../README.md#database-setup) and detect container replacement or restart during [release preparation](../scripts/ops/release_portainer.py), even when the container ID stays the same.
- [x] Exercise [noninteractive database access](../README.md#upgrade-an-existing-project) with restricted password files and [reject stale migration approvals](../test/db/cli-preflight.py) on a disposable TLS database.
- [x] Repeat the pinned read-only preflight without interactive login. The test release verified backup checksums, an offline restore, unchanged held deliveries, independent Docker health checks and recovery after a rate-limited burst.
- [x] Link requests, scoped attempts, orders, payment decisions, verified webhooks and background jobs with [restricted structured traces](CHECKOUT_DIAGNOSTICS.md). The [isolated checkout test](../backends/api/test/e2e/commerce-trace.e2e.spec.ts) covers concurrent buyers, matching store-local references, signature rejection, replay and delivery.
- [x] Sanitize Redis error events and [verify worker startup](../scripts/ops/tests/worker-startup.test.mjs) against rejected and unresponsive connections. Defer consumption and scheduling until all enabled queues are ready.
- [x] Verify a deployed [private API checkout](CHECKOUT_DIAGNOSTICS.md) through a Stripe test webhook, signed replay, queue and simulated delivery. Check normal worker readiness and scheduled reconciliation separately.
- [x] Surface unresolved setup, payment exceptions, failed reconciliation jobs, expired leases, delivery failures, retries and backlog through [private operator checks](OPERATIONS.md). [SQL](../test/db/operator-health.test.mjs) and [worker image](../scripts/ops/fixtures/operations-smoke.mjs) regressions cover access, counts and preservation.
- [x] Verify the aggregate operator report and all three sources manually on a private release.
- [x] Add an opt-in [host collector and private rules](../infra/monitoring/README.md) with [synthetic alert checks](../scripts/ops/tests/test-monitoring.sh).
- [x] Provision a separate [monitoring project](../infra/monitoring/STACK.md) with a dashboard for collection health, payments, notifications, queues and reconciliation. Verify it with synthetic data.
- [x] Measure the local worker report against its time limit with all three sources available. Exercise missing, stale and recovered samples with [collector tests](../scripts/ops/tests/test_collect_operations.py) and [alert rules](../infra/monitoring/operations.rules.test.yml).
- [x] Add optional [checkout window measurements](../infra/monitoring/README.md#optional-checkout-measurements) for stage latency, exception rates, webhook decisions and reconciliation timing with synthetic coverage.
- [x] Reconcile local checkout window counts with observed events, measure rendering time and verify that the [test receiver](../scripts/ops/tests/fixtures/alert_receiver.py) receives a matching incident and recovery.
- [x] Establish [local checkout and order-list baselines](COMMERCE_BENCHMARKS.md) with a synthetic dataset, explicit concurrency, latency percentiles, throughput, error rates, database and simulated provider calls, and provisional demo budgets.
- [x] Measure authenticated checkout and resume over local HTTP at one and four requests in flight. Verify database session use, simulated provider timing and final order, payment and inventory state.
- [x] Verify [tenant isolation, checkout rate limits, secret handling and frontend security headers](M3_SECURITY_VERIFICATION.md) for the active flows using isolated fixtures. Verify deployment-specific controls separately.

**Exit criteria:** An operator can trace and diagnose a failed checkout or job,
critical failures are visible, and measured performance has documented budgets and
follow-up work. Expand instrumentation only when it answers an operational question.

### M4 — Polished commerce demo and bounded read-only copilot

**M4 is active.** Verify private image delivery and confirm the Privacy Policy and Terms of Service before the read-only copilot.

- [x] Protect [concurrent store edits](../test/db/store-settings.test.mjs), page [product and order lists](../test/browser/pagination.test.mjs) and check [client database dependencies](../test/db/commerce-readiness.test.mjs) before release.
- [x] Preserve store setup and settings entries on validation errors and explain address visibility. Local browser tests covered a duplicate slug and a lost response after successful creation.
- [x] Check mobile navigation, cart actions, checkout, order detail and vendor fulfillment in Chrome at 320, 375, 430, 768 and 1280 CSS pixels. Local fixtures included a CAD 12.50 Stripe test order and separate fulfillment checks at every width.
- [x] Offer [sign-out during vendor setup](../clients/vendor/src/app/onboarding/page.tsx) independently of store form validation.
- [x] Limit shopper listings to active stores and products, reflect reservations in availability and verify seller identity before rendering product details.
- [x] Preserve independent product edits, report stale fields and reuse the original store when setup is retried. [Database regressions](../test/db/catalog-integrity.test.mjs) cover owner access and setup recovery.
- [x] Verify test vendor signup through the first listing, including a fresh confirmation email, sign-out, duplicate slug correction, a second setup tab and returning-vendor routing. Replay checks covered lost responses.
- [x] Add [inventory controls](PORTFOLIO_DEMO.md#manage-inventory) and protect stock edits against reservations and releases. Cover direct links to hidden catalog entries and retryable failures with local browser checks.
- [x] Preserve vendor drafts on failed saves. [Browser tests](../test/browser/inventory-retry.test.mjs) cover rejected creates and edits, zero stock on retry and the reload requirement after a conflict.
- [x] Verify [inventory and hidden links](PORTFOLIO_DEMO.md#check-vendor-onboarding) in a private release. The dashboard and buyer pages reflected the final reservation, stale edits, one cancellation release, and missing-page recovery after hiding the listing and store.
- [x] Let sellers [choose address visibility](PORTFOLIO_DEMO.md#check-seller-address-visibility) per store. The API and storefront default to city, province and country. [Database tests](../test/db/order-isolation.test.mjs) cover direct reads and buyer access. [Invoice tests](../clients/storefront/src/app/orders/progress.test.ts) verify the full business address.
- [ ] Obtain approved Privacy Policy and Terms of Service content or destinations. Restore the footer links and verify both while signed out.

- [x] Add [vendor image uploads](PORTFOLIO_DEMO.md#manage-a-product-image), main image replacement and removal, private storefront display and inline price validation. Local browser, API and database fixtures cover retry, disclosure boundaries and stale edits.
- [ ] Verify the private [product image journey](PORTFOLIO_DEMO.md#manage-a-product-image) with the selected S3-compatible bucket and approved read origin after a separate release.
- [x] Compare [paid revenue](../clients/vendor/src/app/dashboard/revenue-card.tsx) by store and currency across equal UTC periods. [Database tests](../test/db/order-isolation.test.mjs) cover receipt dates, duplicates and store isolation. [Dashboard tests](../clients/vendor/src/app/dashboard/revenue.test.ts) cover filters, exact amounts and unavailable reports.
- [x] Demonstrate [buyer order progress and vendor fulfillment](PORTFOLIO_DEMO.md#check-order-progress-and-fulfillment) with local fixtures. Loading, error, empty, cancelled and in-transit layouts fit all five supported widths. The isolated shipment form preserved tracking details after a rejected update.
- [ ] Ship a vendor-scoped, read-only assistant for a small set of store/catalog/order questions, using existing application/API boundaries and auditable tool execution.
- [ ] Decide whether a separate MCP service is justified by a concrete client/protocol requirement before creating another deployable backend.
- [ ] Add repeatable grounding, tenant-isolation, prompt-injection, and tool-failure evaluations plus one browser demo of the read-only assistant.

**Exit criteria:** The commerce demo is reproducible and currency-correct, and the
assistant answers the bounded questions from authorized data with repeatable evaluations.
AI writes, a full storefront builder/publishing system, broad analytics, realtime
expansion, and blockchain remain later backlog until their user value and scope are agreed.

### Planning and estimation rules

- Re-estimate at each milestone boundary using remaining acceptance criteria and actual part-time availability. Do not carry forward the January week numbers or invent completion dates.
- Bring small observability and security tasks into each active slice. Avoid running the full AI, builder, analytics, and platform epics concurrently.
- Keep Supabase authentication, the modular API, shared application/domain packages, and optional worker. Add services or providers only when an active requirement warrants their operational cost.
- Apply DRY/SOLID/KISS through focused changes in the touched workflow. Existing ESLint boundary rules protect the inner packages; no architecture rewrite or universal abstraction project is required.
- Every completed milestone includes reproducible evidence, updated docs, and explicit deferred limitations using the epic definition and done criteria below.

## Implementation Principles

1. **Incremental Delivery:** Each phase produces working software
2. **Test Early:** Tests added from Phase 1 onward
3. **Documentation as Code:** Keep docs updated with implementation
4. **Clean Architecture:** Maintain layer separation throughout
5. **Vertical Slices:** Complete features end-to-end before moving on

## Phase 0: Foundation

### 0.1 Shared Type System ✅

**Goal:** Establish TypeScript type definitions shared across all apps

**Status:** Complete — implemented as two packages following Clean Architecture boundary separation.

**Deliverables:**

- [x] Create `packages/domain/` — core entities, value objects, enums (zero dependencies)
- [x] Create `packages/contracts/` — DTOs, API protocol types (depends on domain)
- [x] Define entity interfaces: UserAccount, VendorProfile, Store, Product, Order, Subscription, Category, Supplier, Invite, Link, Log
- [x] Define value objects: Money (bigint, crypto-aware), Address, GeoPoint, Image, Schedule, Quantity
- [x] Implement MoneyVO class with arithmetic, factories, and formatting (extends ValueObject<Money>)
- [x] Define 20+ business enums: OrderStatus, PaymentMethod, AccountTier, StoreType, etc.
- [x] Define DTOs: auth, stores, products, orders, subscriptions
- [x] Define common types: ApiResponse, Pagination, ErrorCode, FilterOptions
- [x] Setup subpath exports for both packages
- [x] Configure tsup build (ESM, DTS, sourcemaps)

### 0.2 Shared Domain Layer ✅

**Goal:** Implement core business entities with business logic

**Status:** Complete — core DDD infrastructure, StoreModel, ProductModel, MoneyVO, and OrderModel implemented. Domain tests cover invariants, value objects, and aggregate transitions.

**Deliverables:**

- [x] Add core DDD building blocks: `Entity`, `AggregateRoot`, `ValueObject`, `Result<T,E>`, `DomainEvent`
- [x] Add typed domain error hierarchy: `DomainError`, `ValidationError`, `InvariantError`, `NotFoundError`
- [x] Add shared validators: `validateRequired`, `validateSlug`, `validateEmail`, `validateNonNegative`
- [x] Implement `StoreModel` — rich domain model wrapping Store entity interface
- [x] Implement `ProductModel` — rich domain model wrapping Product entity interface
- [x] Implement `MoneyVO` — value object with bigint arithmetic, crypto currencies, formatting
- [x] Implement `OrderModel` — rich domain model with state machine, MoneyVO calculations, guard/transition methods
- [x] Add unit tests (Vitest) for domain models and value objects

**Dependencies:** Phase 0.1

### 0.3 Remaining Domain Models ✅

**Goal:** Complete the domain model layer with remaining aggregate roots

**Status:** Complete — `SubscriptionModel` implemented with cadence logic, lifecycle transitions, and subscriber cap enforcement.

**Deliverables:**

- [x] Implement `SubscriptionModel` — cadence logic and subscriber cap enforcement
- [x] Document domain models (README or JSDoc)

**Dependencies:** Phase 0.2

### 0.4 Application Scaffolding ✅

**Goal:** Scaffold the NestJS API and Next.js frontend apps in their default form — no business logic, just working shells that build, lint, and serve.

**Status:** Complete — API and frontend shells exist, are wired into Turborepo, and build/test/lint/type-check successfully.

**Deliverables:**

- [x] Scaffold `backends/api/` with NestJS (default project with health check)
- [x] Scaffold `clients/storefront/` with Next.js (App Router, Tailwind, default page)
- [x] Scaffold `clients/vendor/` with Next.js (App Router, Tailwind, default page)
- [x] Wire all apps into Turborepo pipeline (build, lint, type-check, test)
- [x] Verify `pnpm build` succeeds for entire monorepo
- [x] Add `.gitignore` entries for app build outputs

**Structure:**

```
backends/api/          # NestJS — default scaffold + health endpoint
clients/storefront/    # Next.js — marketplace/store frontend shell
clients/vendor/        # Next.js — vendor dashboard frontend shell
```

**Notes:** These are intentionally bare-bones scaffolds. Business logic, auth, and database are added in later phases. The goal is to have buildable + deployable containers for CI/CD.

**Dependencies:** Phase 0.1 (monorepo tooling)

### 0.5 CI/CD & Infrastructure Foundation

M1 verified one test release. The full Portainer stack packages both clients. GCP validation and per-PR previews remain separate work.

**Implemented:**

- [x] Multi-stage API image in `infra/docker/api.Dockerfile` and Portainer API image in `backends/api/Dockerfile`.
- [x] Standalone worker image in `backends/worker/Dockerfile`.
- [x] Root `.dockerignore` excluding local credentials, dependencies, and generated outputs from build contexts.
- [x] Development Compose runs authenticated Redis and a worker. The [backend-only stack](../docker-compose.ecomsaas.local.yml) also runs the API. The [full Portainer stack](PORTAINER_DEPLOYMENT.md) includes both Next.js clients and the Stripe test listener, with an optional Cloudflare Tunnel.
- [x] Demo and scale Terraform compositions in `infra/terraform/gcp/` and `gcp-scale/`, each with `access`, `data`, and `deployments` layers and shared modules.
- [x] Artifact Registry, Cloud Run, IAM/WIF, DNS, Scheduler, secrets bootstrap, and optional scale networking/worker/Redis configuration.
- [x] Terraform Cloud state/workspace configuration and documented environment inputs.
- [x] CI secret scanning, build/lint/types/tests/formatting, PostgreSQL and deployment regressions, and actual startup checks for all three backend Dockerfiles.
- [x] Six-layer Terraform formatting/initialization/validation workflow.
- [x] Manual API image publication and opt-in demo promotion after successful CI on current main. Terraform handles scale image rollouts.
- [x] Database upgrade, supported rollback, image retention, and cost guidance in `infra/terraform/README.md`.

**Remaining / Deferred:**

- [x] Complete one deployed environment and recovery rehearsal with evidence (M1).
- [x] Frontend hosting configuration and a deployed browser journey for the selected environment (M1); backend profiles do not host the two Next.js apps.
- [ ] Per-PR previews, cleanup, and preview URL comments, after the routine release path is proven and costs/credential isolation are defined.

**Current layout:**

```text
infra/
├── docker/api.Dockerfile
├── scripts/                # project/bootstrap helpers
└── terraform/
    ├── gcp/{access,data,deployments}/
    ├── gcp-scale/{access,data,deployments}/
    └── modules/
backends/worker/Dockerfile
backends/api/Dockerfile      # Portainer API image
docker-compose.yml          # Redis + worker development stack
docker-compose.ecomsaas.local.yml  # Backend only
docker-compose.portainer.yml       # Full test stack
docker-compose.tunnel.yml          # Optional connector overlay
```

See [infrastructure guidance](../infra/README.md) for the actual commands, inputs,
and validation limits. CI implementation is separate from a successful remote run
for a particular release candidate.

**Dependencies:** Phase 0.4 (scaffolded apps)

### 0.6 Shared Application Layer

**Goal:** Implement reusable use cases (business orchestration)

**Status:** Complete — shared application package delivered with ports, use cases, tests, and docs.

**Deliverables:**

- [x] Create `packages/application/`
- [x] Define repository interfaces (ports): `StoreRepository`, `ProductRepository`, `OrderRepository`, `IdGenerator`
- [x] Implement use cases: `GetStore`, `CreateProduct`, `PlaceOrder`
- [x] Add unit tests
- [x] Document use cases

**Dependencies:** Phase 0.2 (domain)

### 0.7 Shared Infrastructure Utilities — Foundation

**Goal:** Provide shared adapters and runtime utilities consumed by API and worker through application ports.

**Status:** Foundation and the Redis, BullMQ, Supabase client, S3-compatible storage, email, and secrets adapters are implemented. Checkout and related jobs emit structured diagnostics. External monitoring remains planned.

**Deliverables:**

- [x] `packages/infrastructure/id-generator/` — Crypto-based ID generation service (production-ready, uses Node.js crypto)
- [x] `packages/infrastructure/logger/` — Logging abstraction with Pino adapter (production-ready)
- [x] `packages/infrastructure/secrets/` — Secrets management interfaces with env and Infisical-backed adapters
- [x] `packages/infrastructure/http/` — HTTP client with retry, timeout, auth hooks, error handling (native fetch)
- [x] `packages/infrastructure/cache/` — Cache interface with in-memory reference implementation
- [x] `packages/infrastructure/queue/` — Queue interface with in-memory reference implementation
- [x] `packages/infrastructure/database/` — Database interface with stub reference implementation
- [x] `packages/infrastructure/storage/` — Object storage interface with in-memory reference implementation
- [x] [Tracing](../packages/infrastructure/src/tracing/) includes a restricted commerce event writer and generic console and no-op adapters.
- [x] Adapter tests and documentation (README + JSDoc)

**Current adapter evidence and remaining work:**

- Redis cache and BullMQ queues are implemented in `packages/infrastructure/src/cache/` and `queue/`.
- Supabase repositories use `createSupabaseClient`; the generic SQL `Database` interface remains a stub/reference implementation. Migrations are SQL files applied with the Supabase CLI.
- S3-compatible object storage is implemented; the [vendor editor](../clients/vendor/src/app/dashboard/products/image-field.tsx) uses it through the API when enabled.
- API/worker secrets preload and local environment loading are implemented.
- [Checkout diagnostics](CHECKOUT_DIAGNOSTICS.md) use local JSON output. Private checkout verification passed. The [operations command](OPERATIONS.md) offers a private metrics export. Validate scheduled collection during [deployment verification](#release-checks-outside-the-local-demo).

**Dependencies:** None (independent of other sub-phases)

**Note:** ID generation is now consumed through an application-layer port (`IdGenerator`)
and implemented by infrastructure adapter(s), preserving clean boundaries and SRP.

### 0.8 Shared Validation Layer

**Goal:** Centralized validation schemas

**Status:** Complete — validation package delivered with shared schemas, helpers, and tests.

**Deliverables:**

- [x] Create `packages/validation/`
- [x] Zod schemas for domain entities and API request DTOs
- [x] Validation helpers (`validateSchema`, `safeValidateSchema`)
- [x] Tests

**Dependencies:** Phase 0.1 (domain + contracts)

### 0.9 Shared UI Component Library

**Goal:** Reusable React components for frontends

**Deliverables:**

- [x] Create `packages/ui/`
- [x] Setup Tailwind + shadcn/ui
- [x] Implement base components: Button, Input, Card, Modal
- [x] Storybook for component documentation
- [x] Tests for core/web/native UI helpers (Vitest)

**Current Status Notes:**

- Shared tokens and core style contracts are implemented for cross-platform reuse.
- Web adapter components are implemented in `@ecomsaas/ui/web`.
- Native adapter style helpers are implemented in `@ecomsaas/ui/native`.
- Tailwind + shadcn primitives and Storybook stories are implemented in `packages/ui`.

**Dependencies:** None (independent of other sub-phases)

**Phase 0 Completion Criteria:**

- Shared packages and applications build and are importable across the workspaces.
- Backend images build and run, and reference infrastructure passes static/offline validation.
- Routine live deployment and recovery are evidenced in M1.
- Test both frontend images in the selected live environment. Branch previews remain deferred.

---

## Phase 1: API Foundation

> **Note:** The NestJS shell was scaffolded in Phase 0.4. This phase adds database, auth, business logic, and the first real endpoint.

### 1.1 Database Setup

**Goal:** Connect to Supabase and setup migrations

**Status:** Complete — database schema, Supabase client, config wiring, and repository pattern all implemented.

**Deliverables:**

- [x] Supabase local dev setup (Supabase CLI `init`, `config.toml`)
- [x] Initial database schema migration (`profiles`, `vendor_profiles`, `stores`)
- [x] Migration includes: enum types, RLS policies, auto-updated timestamps, indexes
- [x] Seed data script for local development (profiles + vendor + store linked to existing auth users)
- [x] `createSupabaseClient` factory in `@ecomsaas/infrastructure/database`
- [x] API bootstrap preload (secrets → `process.env` before NestJS boot)
- [x] Typed `AppConfig` + `REQUIRED_SECRET_KEYS` in `backends/api/src/config/`
- [x] NestJS `DatabaseModule` (global) exposing `SUPABASE_CLIENT` + `SUPABASE_ANON_CLIENT` tokens
- [x] `.env.example` documenting required variables
- [x] DECISIONS.md: Supabase client vs SQL Database interface architectural decision
- [x] Repository pattern implementation (base repository + concrete implementations)

**Notes:**

- The initial migration established profiles, vendors, and stores. Later migrations add products, orders, payments, notification delivery, and recovery RPCs; apply the pending migration history in order.
- The `createSupabaseClient` factory is separate from the SQL `Database` interface. Repositories use the Supabase JS client (PostgREST) directly — see DECISIONS.md.

**Dependencies:** Phase 0.4 (scaffolded API), Phase 0.7 (infrastructure secrets)

### 1.2 Authentication Integration

**Goal:** Integrate Supabase Auth with NestJS

**Status:** Supabase JWT guards, roles, and explicit API ownership checks are implemented. API repositories use a service-role client that bypasses RLS; request-scoped JWT propagation is not implemented and is a separate architectural option, not the current authorization mechanism.

**Deliverables:**

- [x] Supabase client setup in API
- [x] JWT validation guard (SupabaseAuthGuard)
- [x] User extraction from token (`CurrentUser` decorator)
- [x] Role-based guards foundation (`Roles` decorator + `RolesGuard`)
- [x] Auth module scaffolding (`AuthModule`, `/auth/me`)
- [x] Tests for auth guards
- [ ] Evaluate request-scoped JWT propagation if user-scoped API database access is adopted; retain explicit ownership/tenant-isolation coverage for the current service-role strategy
- [x] Complete role strategy integration across feature modules/endpoints

**Future Improvement Options (after workflow baseline is stable):**

- Keep remote token validation with Supabase `auth.getUser(token)` as a fallback option when secret/JWKS handling changes.
- Add Supabase JWKS-based local verification if the project moves away from the shared JWT secret approach.
- Move JWT verification to an API gateway / edge layer for centralized auth checks.

### 1.3 First API Endpoint (Vertical Slice)

**Goal:** Implement `GET /api/v1/stores/:slug` as a vertical slice proving the full Clean Architecture stack

**Status:** Complete — stores vertical slice implemented with repository adapter, validation, mapping, role-aware endpoint, tests, and Swagger docs.

**Deliverables:**

- [x] StoresModule with controller and service
- [x] Wire GetStoreUseCase from application layer
- [x] Supabase StoreRepository implementation
- [x] DTO validation (Zod pipe)
- [x] Map domain entity to StoreResponse
- [x] Unit + integration tests
- [x] Swagger documentation

### 1.4 API Testing Framework

**Goal:** Establish comprehensive testing strategy

**Status:** Vitest unit tests and supertest API e2e tests are implemented. M1 covered one deployed browser purchase through fulfillment. M2 covers interrupted checkout and retry scenarios.

**Deliverables:**

- [x] Unit test setup (Vitest)
- [x] Integration test setup (supertest)
- [x] Test database strategy (mock Supabase client with factory helpers)
- [x] Example tests for all layers
- [x] CI integration

**Completion Criteria:**

- API runs locally on port 3000
- Health check returns 200
- GET /stores/:slug works end-to-end
- All tests passing
- Swagger UI accessible

---

## Phase 2: Core Backend Implementation

### 2.1 Store Management API

**Goal:** Complete CRUD operations for stores

**Status:** Complete — full CRUD with slug validation, marketplace listing, ownership guards, PublicStoreResponse for public endpoints.

**Deliverables:**

- [x] `POST /api/v1/stores` - Create store
- [x] `GET /api/v1/stores/:id` - Get store by ID
- [x] `GET /api/v1/stores/slug/:slug` - Get by slug
- [x] `PUT /api/v1/stores/:id` - Update store
- [x] `DELETE /api/v1/stores/:id` - Soft delete
- [x] `GET /api/v1/stores` - List all (marketplace)
- [x] Slug validation and uniqueness
- [x] Tests and documentation

### 2.2 Product Management API

**Goal:** Complete product catalog operations

**Status:** Complete — product CRUD, API-mediated S3 image uploads and inventory management.

**Deliverables:**

- [x] `POST /api/v1/products` - Create product
- [x] `GET /api/v1/products/:id` - Get product
- [x] `PUT /api/v1/products/:id` - Update product
- [x] `DELETE /api/v1/products/:id` - Soft delete
- [x] `GET /api/v1/stores/:storeId/products` - List store products
- [x] **S3/MinIO Storage Adapter** for `@ecomsaas/infrastructure` (file uploads, presigned URLs)
- [x] Image upload integration (using Storage adapter)
- [x] Inventory management
- [x] Tests and documentation

### 2.3 User & Vendor Management

**Goal:** User profile and vendor operations

**Status:** Complete — user self-service, vendor CRUD with IDOR fix on GET /vendors/:id.

**Deliverables:**

- [x] `GET /api/v1/users/me` - Current user profile
- [x] `PUT /api/v1/users/me` - Update profile
- [x] `POST /api/v1/vendors` - Become vendor
- [x] `GET /api/v1/vendors/:id` - Get vendor (ownership enforced)
- [x] `PUT /api/v1/vendors/:id` - Update vendor
- [ ] Vendor verification flow (deferred — requires email/document verification infrastructure)
- [x] Tests and documentation

### 2.4 Search & Filtering

**Goal:** Product and store search functionality

**Status:** Complete — search via query params on existing list endpoints using PostgreSQL ilike + exact count pagination.

**Deliverables:**

- [x] `GET /api/v1/stores?q=...&storeType=...&sortBy=...&offset=...&limit=...`
- [x] `GET /api/v1/products?q=...&storeId=...&categoryId=...&availability=...&minPrice=...&maxPrice=...`
- [x] Filtering by store type, category, price range, availability
- [x] Sorting options (name, price, createdAt; asc/desc)
- [x] Pagination with exact total count (`{ count: 'exact' }`)
- [x] PostgreSQL `ilike` for text search via Supabase PostgREST
- [x] Unit and API e2e coverage for search/filtering

**Completion Criteria:**

- All core CRUD operations working
- Comprehensive tests
- Swagger docs complete
- Search functional

---

## Phase 3: Frontend Implementation ✅

**Status:** Complete — Supabase SSR auth, API clients, login/register pages, protected routes, and shared UI wiring delivered across both apps.

> **Note:** Next.js shells were scaffolded in Phase 0.4. This phase adds Supabase auth, API integration, layouts, and routing. Moved after core backend so frontends have real endpoints to consume.

### 3.1 Frontend Auth & API Integration

**Goal:** Setup API communication from frontends

**Deliverables:**

- [x] Shared `@ecomsaas/api-client` factory consumed by both apps through small auth-header wrappers
- [x] Auth token injection (Bearer token from Supabase session)
- [x] Error handling (`ApiError` class with status/message)
- [ ] Retry logic _(deferred — TanStack Query handles retries at query level)_
- [x] TanStack Query setup for data fetching (`QueryProvider` in layout)
- [x] Example API call from frontend (home pages fetch session/user)

Vendor actions use `clients/vendor/src/lib/server-api-client.ts` on the server. The storefront client sends authenticated checkout requests through the same-origin route. Both use `createApiClient` from `@ecomsaas/api-client`.

### 3.2 Authentication UI

**Goal:** Login and registration flows for both apps

**Deliverables:**

- [x] Login page (both apps)
- [x] Registration page (both apps — vendor includes `businessName` field)
- [x] Password reset flow (forgot-password + reset-password pages, both apps)
- [x] Protected route wrapper (Next.js middleware + server-side session check)
- [x] Auth state management (Supabase SSR — server/browser clients, no Zustand needed)
- [x] Redirect logic after auth (vendor → dashboard, storefront → home)

**Completion Criteria:**

- Both apps run locally (different ports)
- Can register and login
- Protected pages require auth
- Can call API successfully

---

## Phase 4: Vendor App Development ✅

**Status:** Complete — vendor onboarding, dashboard, product CRUD, and store settings. Stripe Connect and charts with real data remain deferred.

### 4.1 Vendor Registration Flow

**Goal:** Complete vendor onboarding

**Status:** Complete — 2-step onboarding wizard with defensive profile creation for pre-trigger accounts.

**Deliverables:**

- [x] Multi-step registration form (2-step: store info → business details)
- [x] Business information collection (store type, description)
- [x] Store creation wizard (name, slug, description, type)
- [ ] Stripe Connect onboarding _(deferred to payment integration phase)_
- [x] Email verification (Supabase Auth built-in)
- [x] Redirect to dashboard on success

### 4.2 Store Dashboard

**Goal:** Vendor home page with overview

**Status:** Complete — dashboard shell with sidebar, topbar, stats cards, and store info.

**Deliverables:**

- [x] Live product/order counts and ledger-backed paid totals grouped by currency
- [ ] Recent orders widget on dashboard _(order listing/detail pages exist separately)_
- [x] Quick actions (add product, etc.)
- [x] Store status indicator
- [ ] Charts _(later Phase 10.1 scope)_

### 4.3 Product Management UI

**Goal:** Full product CRUD in vendor app

**Status:** Complete — unified ProductForm component for create/edit, listing table, delete action.

**Deliverables:**

- [x] Product list page (table with availability badges, formatted prices)
- [x] Add product form (unified ProductForm component)
- [x] Edit product page (shared ProductForm with pre-populated data)
- [x] Delete product confirmation
- [x] Upload, preview, replace and remove the primary photo in the shared product editor.
- [x] Track quantity, restock, edit the low-stock threshold and report stale inventory changes in the [shared product form](../clients/vendor/src/app/dashboard/products/inventory-fields.tsx).
- [ ] Product variants _(future)_

### 4.4 Store Settings

**Goal:** Store configuration interface

**Status** Store details, contact information, activation and business address share a validated form. Sellers can opt in to publishing their full address in Store Settings.

**Deliverables:**

- [x] Store information editor (name, slug, description, type)
- [ ] Branding settings (logo, colors) _(deferred — needs asset upload)_
- [x] Domain/slug management (display, not editable yet)
- [ ] Notification preference settings UI _(backend operational-alert preferences exist in Phase 10.4)_
- [ ] Integration settings (Stripe, etc.) _(deferred)_

**Completion Criteria:**

- ✅ Vendor can manage the implemented store/product/order fields; deferred settings remain listed above
- ✅ All forms validated
- ✅ Good UX (loading states, toast feedback, errors)
- ✅ Mobile navigation, vendor order actions and printable packing slips checked locally in Chrome. Physical device and other browser checks remain open.

---

## Phase 5: Marketplace Development ✅

**Status:** Complete — marketplace storefront with store pages, product detail, and multi-vendor shopping cart.

### 5.1 Marketplace Home Page ✅

**Goal:** Storefront discovery and browsing

**Status:** Complete — featured stores, store listings, search, category filters, responsive layout.

**Deliverables:**

- [x] Featured stores carousel
- [x] Store listings with filters
- [x] Search bar
- [x] Category navigation
- [x] Responsive design
- [ ] SEO optimization (deferred to Phase 9.3)

### 5.2 Individual Store View ✅

**Goal:** Render vendor store pages

**Status:** Complete — store page with branding, product grid, store info. Subdomain routing deferred.

**Deliverables:**

- [x] Store page with branding
- [x] Product grid/list
- [x] Store information section
- [x] Search within store
- [ ] Subdomain routing (deferred)
- [ ] SSG/ISR for performance (evaluate in Phase 9.3 after M3 measurement)

### 5.3 Product Detail Pages ✅

**Goal:** Rich product presentation

**Status:** Core product info, pricing, and add-to-cart are implemented. Variant selection and image-gallery polish remain deferred.

**Deliverables:**

- [x] Product information
- [x] Price and availability
- [x] Add to cart button
- [x] Vendor information
- [x] Basic meta tags
- [ ] Image gallery (single main image is implemented, with a placeholder when absent)
- [ ] Related products (deferred)

### 5.4 Shopping Cart ✅

**Goal:** Multi-vendor cart implementation

**Status:** Complete — Zustand cart with multi-vendor grouping, localStorage persistence, quantity controls.

**Deliverables:**

- [x] Cart state management (Zustand)
- [x] Add/remove items
- [x] Quantity updates
- [x] Cart grouping by vendor
- [x] Cart persistence (localStorage)
- [x] Cart preview (sidebar)
- [x] Empty cart state

[Cart storage](../clients/storefront/src/lib/cart-store.ts) keeps items and consumed
receipt identifiers together for each cart. `groupedByStore()` derives store groups
and `subtotalsByCurrency()` derives currency-specific totals. Checkout saves
attempts separately for each buyer and store. Shipping drafts stay in memory.

**Completion Criteria:**

- Marketplace fully browsable
- Store pages render at `/stores/[slug]`; subdomain routing remains Phase 9.3 backlog
- Cart works across multiple vendors
- Performance is measured in M3; no Lighthouse or capacity target is claimed as achieved without recorded results

---

## Phase 6: Order & Payment System

### 6.1 Checkout Flow ✅

**Goal:** Complete checkout implementation

Checkout uses one order and PaymentIntent per store. A persisted attempt supports retries. [Order recovery](STRIPE_SETUP.md#interrupted-payments-and-upgrades) can resume an attached intent after storage loss. See the [M2 acceptance record](STRIPE_SETUP.md#private-checkout-acceptance) for interrupted payments and later-store recovery.

**Deliverables:**

- [x] Checkout page (3-step flow)
- [x] Shipping information form
- [x] Payment method selection (Stripe Elements)
- [x] Order summary
- [x] Multi-vendor order splitting
- [x] Loading and error states
- [x] Verify redirect receipts against the authenticated order and require a matching local attempt before clearing paid cart lines.

### 6.2 Stripe Payment Integration ✅

**Goal:** Payment processing with Stripe

**Status:** Complete — Stripe PaymentIntent checkout, webhook handling with idempotency, and signature verification are in place. Stripe Connect (platform fees and vendor payouts) remains deferred.

**Deliverables:**

- [x] Payment Intent creation
- [x] Payment confirmation (Stripe Elements)
- [x] Webhook handling (payment_intent.succeeded, payment_intent.payment_failed)
- [x] Idempotent ConfirmOrder use case
- [x] Automated gateway/webhook tests with provider doubles
- [x] Record the [deployed Stripe test-mode browser and webhook journey](M1_RELEASE_PROOF.md).
- [ ] Stripe Connect setup for vendors (deferred)
- [ ] Platform fee calculation (deferred)
- [ ] Refund capability (deferred)

### 6.3 Order Management API ✅

**Goal:** Order CRUD and status management

**Status:** Complete — atomic order persistence, domain state machine, RLS hardening, vendor access control. 4 rounds of security review applied.

**Deliverables:**

- [x] `POST /api/v1/stores/:storeId/orders` — Place order
- [x] `GET /api/v1/orders/:id` — Get order detail
- [x] `GET /api/v1/orders` — List customer orders
- [x] `GET /api/v1/stores/:storeId/orders` — Vendor store orders
- [x] `PUT /api/v1/orders/:id/status` — Update status (vendor)
- [x] Order state machine (domain VALID_TRANSITIONS + DB trigger enforcement)
- [x] Atomic order save RPC with sequence-based reference IDs
- [x] Security hardening: RLS, vendor update trigger, RPC lockdown
- [x] Connect order transitions to the Phase 7.3 email handlers through the outbox.
- [ ] Verify external delivery after the deferred sender setup.

### 6.4 Order Management UI ✅

**Goal:** Order views for customers and vendors

**Status:** Complete — vendor-side and customer-side order management shipped.

**Deliverables:**

**Customer Side (Marketplace):**

- [x] Order history page — `/orders` with store name, status badges, total
- [x] Order detail page — `/orders/:id` with items table, totals, shipping info
- [x] Order tracking — status timeline component showing order progression
- [x] Download invoice — print-friendly invoice page with `@media print` CSS

**Vendor Side (Vendor App):**

- [x] Orders list (filterable by status) — status pill filter, table with customer join
- [x] Order detail page — items table, totals breakdown, payment/fulfillment/customer info
- [x] Update order status action — server action with DB trigger enforcement, shipping form with tracking
- [x] Dashboard stats — live order count + revenue
- [x] Sidebar navigation — Orders nav item
- [x] Print packing slip — print-friendly packing slip page with item checklist (no prices)
- [ ] Order analytics (deferred)

**Completion Criteria:**

- Core order placement, lifecycle, payment/webhook, and notification paths have automated coverage.
- M1 proves a deployed customer/vendor journey and M2 proves the documented checkout failure/resume cases.
- Stripe Connect, vendor payouts, platform fees, and refunds remain deferred; current checkout does not implement marketplace settlement.

---

## Phase 7: Background Jobs, Scalability & Code Quality

### 7.0 Package Audit & Vulnerability Remediation ✅

**Goal:** Record the dependency remediation baseline and repeat an audit for each release candidate.

**Status:** Historical remediation completed with 47 → 0 findings at that audit. This is a point-in-time result; rerun the configured dependency audit for a current release and document any remaining findings.

**Deliverables:**

- [x] Run `pnpm audit` — found 47 vulns (2 critical, 23 high, 22 moderate)
- [x] `pnpm update --recursive` — updated all packages within semver ranges (47 → 8 vulns)
- [x] Add `vite@7.3.2` as explicit root devDependency — fixes 3 high + 1 moderate vite vulns
- [x] Add `pnpm.overrides` for `vite` and `file-type` — forces patched versions in transitive deps
- [x] Verify: `pnpm build` (10/10), `pnpm test`, `pnpm lint` (16/16), `pnpm type-check` (15/15) pass
- [x] Zero critical/high/moderate vulnerabilities in `pnpm audit`

**Notable updates:**

- NestJS ecosystem: 11.1.14 → 11.1.18 (fixes `@nestjs/core` injection vuln GHSA-36xv-jgw5-4q75)
- React: 19.2.4 → 19.2.5
- Supabase: 2.100.0 → 2.103.0
- Turbo: 2.7.5 → 2.9.6
- Vitest: 4.0.18 → 4.1.4
- @typescript-eslint: 8.53.1 → 8.58.1
- axios (transitive via @infisical/sdk): patched via update (SSRF + header injection)
- minimatch (transitive via eslint): patched via update (ReDoS)
- rollup (transitive via unplugin-swc): patched via update (path traversal)

**Major version bumps deferred (documented):**

- ESLint 9 → 10 (breaking config format changes)
- Next.js 15 → 16 (breaking — `next lint` removal, API changes)
- TypeScript 5 → 6 (breaking — new strictness checks)
- Storybook 8 → 10 (major overhaul, vite peer dep mismatch)
- Pino 9 → 10 (breaking API changes)

**Dependencies:** None

### 7.1 Code Quality Review & Standards Compliance

**Goal:** Address Clean Architecture drift, SOLID/DRY violations, and scalability impediments identified during Phase 6 review.

The initial review actions are implemented. Checkout and normalized webhook handling now use application use cases and shared checkout response contracts. The [architecture assessment](ARCHITECTURE.md#current-architecture-assessment) describes the current boundaries.

**Deliverables:**

**High Priority:**

- [x] Route vendor mutations through API instead of direct Supabase writes (onboarding/actions.ts rewritten to call API; products/orders/settings already routed in Phase 4/6)
- [x] Move Stripe webhook idempotency from process-local `Set<string>` to durable storage (`WebhookEventLog` port + Supabase adapter backed by `webhook_events` table with unique constraint)

**Medium Priority:**

- [x] Redesign Queue port interface from SQS-shaped to BullMQ-shaped (application `JobDispatcher` producer port plus infrastructure `Queue.add/process` consumer/runtime contracts)
- [x] Atomic placement via `OrderPlacementStore` and `place_order_atomic`, combining stock reservation, reference allocation, and order persistence in one transaction

**Low Priority:**

- [x] Extract duplicated `api-client.ts` to shared package (`@ecomsaas/api-client` with `createApiClient()` factory)
- [x] Replace placeholder customer name in `enrichOrder` with profile lookup (UserRepository injection)
- [x] Address lint warnings (storefront `<img>` → `next/image`)

**Dependencies:** Phase 7.0

### 7.2 Redis + BullMQ Infrastructure + Docker Compose ✅

**Goal:** Replace in-memory queue/cache with production Redis/BullMQ adapters. Add Docker Compose for local development.

**Status:** Complete — RedisCache (ioredis), BullMQQueue adapters, Docker Compose with Redis, Bull Board admin UI with Basic Auth, health check with Redis status.

**Deliverables:**

- [x] Separate application job dispatch from infrastructure queue processing/lifecycle contracts
- [x] Implement BullMQ adapter for `JobQueue` port (retry/backoff, delayed jobs, single-worker dispatch map)
- [x] Implement Redis cache adapter for existing `Cache` interface (ioredis, key namespacing, safe `clear`)
- [x] `docker-compose.yml` with Redis service
- [x] Mount Bull Board at `/admin/queues` behind HTTP Basic Auth (disabled without a password in every environment)
- [x] Redis connection config via secrets/env (REDIS_URL or REDIS_HOST/PORT, graceful in-memory fallback)
- [x] Health check endpoints for Redis connectivity
- [x] Fix `follow-redirects` vulnerability via pnpm override (>=1.16.0)

**Dependencies:** Phase 7.1 (queue port redesign)

### 7.3 Email Infrastructure & Notifications

**Goal:** Add email sending capability. Define port, implement adapter, create templates, wire to order events.

**Status** Order publishing, consumers and adapters implemented. Deployment delivery proof remains open.

**Deliverables:**

- [x] `EmailSender` interface in `packages/application/src/ports/`
- [x] Production adapter (Resend) + dev adapter (ConsoleEmailSender)
- [x] HTML email templates: order confirmation, status update, base layout
- [x] Publish order placement and status changes through the outbox and API relay
- [x] Shared API/worker email handlers with versioned notification lease claims and token-fenced completion
- [x] Durable cross-instance idempotency store for order emails and operational notifications

**Dependencies:** Phase 7.2

### 7.4 Background Worker & Scheduled Jobs

**Goal:** Create the worker application and scheduled job infrastructure, then implement the reconciliation, alerting, and cleanup job logic.

**Status:** Completed for the core worker slice — standalone Node.js worker, BullMQ consumers, explicit runtime modes, cron registration, graceful shutdown, and the three scheduled processors now run through application use cases with worker-side adapters.

**Deliverables:**

- [x] Create `backends/worker/` — lightweight Node.js process (no NestJS, standalone)
- [x] Connect to same Redis and share `@ecomsaas/infrastructure` plus shared `@ecomsaas/application` use cases
- [x] Register cron schedules for payment reconciliation (hourly), low-stock alerts (daily), and stale order cleanup (daily)
- [x] Implement BullMQ worker wiring with structured logging, retry/backoff, and graceful shutdown
- [x] Add the worker to Turborepo and the current Redis-focused Docker Compose stack
- [x] Implement payment reconciliation processor logic
- [x] Implement low-stock alert processor logic
- [x] Implement stale order cleanup processor logic

**Architecture:**

```
API (producer) → Redis/BullMQ → Worker (consumer)
Worker (`scheduler` or `all`) → Redis/BullMQ → Worker (`consumer` or `all`)
```

**Dependencies:** Phase 7.2, Phase 7.3

**Completion Criteria:**

- Historical audit remediation recorded; current release audit findings reviewed (7.0)
- Reviewed business mutations and checkout orchestration use API and application boundaries (7.1).
- Redis + BullMQ operational, Bull Board accessible (7.2)
- Order email delivery evidence deferred until a test sender is configured (7.3)
- Worker running scheduled jobs with real business behavior rather than stub handlers (7.4)

### 7.5 Demo Redis Removal Direction

**Goal:** Keep the low-cost `gcp/` demo stack Redis-free after the low-idle redesign while preserving Redis in `gcp-scale/` as the scalable reference architecture.

**Status** The cloud demo configuration is implemented. Live GCP verification remains separate from M1.

**Decisions:**

- `gcp/` now removes the Redis dependency by routing cron-driven automation through authenticated internal API jobs invoked by Cloud Scheduler.
- `gcp-scale/` should continue to use Redis-backed queueing and caching to represent the higher-scale architecture.
- Demo behavior may rely on direct execution or other non-Redis paths where durability is not a demo requirement.
- Documentation must distinguish the Redis-free demo deployment from the Redis-backed `gcp-scale` reference architecture.

---

## Roadmap rebaseline and delivery evidence (December 2026)

Deployment recovery update, December 2026. Actual API container entrypoints, local env precedence, Portainer variable mapping, supported Scheduler retries, rendered worker startup, and environment-scoped secret loading have regression coverage. Scale and Portainer run automation and email consumers on distinct queues. The [API relay](../backends/api/src/email/order-email-relay.ts) dispatches order emails from the outbox. Provider delivery still needs verification. Database migration tests cover legacy notification clients, the versioned lease RPC, historical Stripe states, per-order failure isolation, and payment-aware inventory release. The backend upgrade procedure requires drained consumers and preserves the old notification RPC for rollback. Live GCP application, certificate activation, and capacity measurements remain environment validation tasks. See [deployment and cost guidance](../infra/terraform/README.md#deployment-profiles-and-costs).

The final review fixes add a forward payment migration tested against a recorded earlier schema, cursor pagination through retained stale orders, and a stateful rollout test for traffic pinned after rollback. Bootstrap tests exercise organization versus project IAM grants and the Binary Authorization attestor role. Portainer and Terraform Cloud setup instructions now use their actual credential input paths.

Rollback compatibility is explicitly limited to original boolean notification clients and versioned-v2 clients. A regression runs the frozen adapter extracted from the earlier unversioned JSON-client image against the repaired schema and proves that it requires a patched v2 image before rollback. Each release record must identify exact image digests and their matching queue/runtime configuration.

M1–M4 above define the active roadmap, replacing the May phase-number/calendar sequence. Release proof and checkout correctness precede broad feature expansion, with a small observability track alongside them. Phases 8–11 below retain the detailed backlog; only the subsets explicitly selected by M1–M4 are scheduled next. Blockchain remains exploratory and outside the active milestones.

### Epic Definition Standard

Every new epic in Phases 8-11 must include the following before implementation begins:

- **Problem:** What user or operator pain this solves
- **Primary User:** Vendor, customer, platform operator, or internal developer
- **Outcome:** A measurable or directly demoable result
- **Scope Included:** Explicit list of behaviors or screens in scope
- **Scope Excluded:** Non-goals to keep the slice bounded
- **Technical Approach:** Key services, packages, and data flow involved
- **Telemetry:** Logs, traces, metrics, and audit data required to operate it
- **Tests Required:** Unit, integration, e2e, and any evaluation coverage needed
- **Demo Scenario:** One short path that proves the epic is working end-to-end

### Definition of Done for Product Epics

An epic is complete only when all of the following are true:

- [ ] Acceptance criteria pass in a local or preview environment
- [ ] Relevant docs are updated
- [ ] Telemetry for the new flow exists and has been manually inspected
- [ ] Failure states are visible to the user or operator
- [ ] At least one end-to-end demo scenario is reproducible
- [ ] Required tests for the slice are added or updated

---

## Phase 8: AI Vendor Copilot

**Goal:** Add a vendor-facing AI assistant that can safely read store context, draft content,
and perform approved actions through explicit tool invocation.

### 8.1 Copilot Foundations

**Epic Definition:**

- **Problem:** Vendors have to manually navigate multiple screens to find store context and perform repetitive configuration work.
- **Primary User:** Vendor
- **Outcome:** Vendors can ask questions about store data and receive grounded responses using live platform context.

**Deliverables:**

- [ ] Choose orchestration placement for the bounded read-only M4 slice; create `backends/mcp/` only if a concrete client/protocol requirement warrants a separate service
- [ ] Implement MCP protocol surface and internal API client wiring
- [ ] Add authentication, vendor scoping, and rate limiting for assistant sessions
- [ ] Persist chat sessions and message history
- [ ] Define audit log structure for prompts, tool calls, outcomes, and failures

**Scope Excluded:**

- Autonomous background mutations without user approval
- Customer-facing assistant experiences

### 8.2 Read-Only Tools

**Goal:** Ground the assistant in actual platform state before enabling writes.

**Deliverables:**

- [ ] `getStoreInfo` tool
- [ ] `listProducts` tool
- [ ] `getOrderStats` tool
- [ ] `getLowStockSummary` tool
- [ ] Structured JSON schemas and validation for all read tools
- [ ] Tool error surfaces for permission failures and unavailable data

### 8.3 Assisted Content and Catalog Actions

**Goal:** Let vendors use AI for useful work, but only through explicit review and confirmation.

**Deliverables:**

- [ ] Draft product creation from natural-language prompt
- [ ] Product description and SEO copy generation
- [ ] Shipping, return-policy, and FAQ drafting
- [ ] `createProduct` and `updateStoreSettings` tools with preview-before-apply flow
- [ ] Mutation confirmation UX in vendor app
- [ ] Audit trail of approved and rejected mutations

### 8.4 Chat UX, Evaluation, and Guardrails

**Goal:** Make the assistant trustworthy rather than merely impressive.

**Deliverables:**

- [ ] Vendor chat panel with tool execution timeline
- [ ] Response streaming and cancel/retry controls
- [ ] Evaluation suite with at least 10 representative prompts and expected outcomes
- [ ] Prompt injection and unsafe-action guardrails for tool-enabled flows
- [ ] Fallback responses for tool failures and out-of-scope requests

**Completion Criteria:**

- Vendors can ask store-specific questions and receive grounded responses
- Vendors can generate product drafts and approve changes before mutation
- Every tool invocation is auditable
- At least one end-to-end copilot flow has e2e coverage
- Evaluation prompts are repeatable and documented

---

## Phase 9: Storefront Builder, Publishing, and Discovery

**Goal:** Move the storefront experience beyond CRUD by adding customization, preview, publishing,
and discoverability features.

### 9.1 Branding and Theme Management

**Epic Definition:**

- **Problem:** Current store settings are mostly operational and do not let vendors shape a differentiated storefront.
- **Primary User:** Vendor
- **Outcome:** Vendors can control the visual identity of their store without code.

**Deliverables:**

- [ ] Branding settings for logo, cover image, colors, and typography presets
- [ ] Media upload flow for storefront brand assets
- [ ] Theme token persistence in store settings
- [ ] Preview rendering in vendor app before publish

### 9.2 Homepage Composition and Publish Workflow

**Goal:** Give vendors control over what appears on the storefront home page and when it goes live.

**Deliverables:**

- [ ] Configurable homepage sections (hero, featured products, categories, announcement banner)
- [ ] Draft vs published storefront state
- [ ] Preview URL or draft mode for unpublished changes
- [ ] Publish action with change summary
- [ ] Basic revert/rollback of latest published configuration

### 9.3 SEO, Routing, and Performance

**Goal:** Improve store discoverability and make the storefront feel platform-grade.

**Deliverables:**

- [ ] Per-store and per-product SEO metadata fields
- [ ] Sitemap, canonical URL, and Open Graph support for store pages
- [ ] Subdomain routing implementation for vendor stores
- [ ] Image optimization pass for storefront media-heavy pages
- [ ] Baseline Lighthouse review and documented follow-up items

### 9.4 Discovery Enhancements

**Goal:** Make the marketplace more useful as a browsing surface.

**Deliverables:**

- [ ] Featured collection and merchandising slots on marketplace home
- [ ] Related products on product detail pages
- [ ] Store-level featured categories or collections
- [ ] Search relevance tuning backlog based on real browsing behavior

**Completion Criteria:**

- Vendor can edit storefront branding and preview changes safely
- Vendor can publish a draft storefront state
- Storefront pages expose meaningful SEO metadata
- Subdomain routing works for at least one local and one deployed scenario
- Marketplace discovery experience shows at least one new merchandising capability

---

## Phase 10: Analytics, Realtime Operations, and Automation

**Goal:** Turn the platform into an operational product with live data, actionable insights,
and completed background automation.

### 10.1 Vendor Analytics Dashboard

**Epic Definition:**

- **Problem** Vendors can compare paid totals by currency across date ranges. Product performance and stock risks still require separate investigation.
- **Primary User:** Vendor
- **Outcome:** Vendors can see store health, sales performance, and operational issues from one screen.

**Deliverables:**

- [x] Basic live product/order counts and revenue query
- [x] Group paid totals by currency and exclude cancelled and fully or partially refunded orders
- [ ] Average order value, top products, and low-stock risk metrics (later analytics scope)
- [x] Date-range filters and previous-period comparison
- [ ] Dashboard cards plus at least two chart views
- [ ] Drill-down links from dashboard widgets into orders/products screens

### 10.2 Insight Layer

**Goal:** Add human-readable summaries and recommendations grounded in actual store metrics.

**Deliverables:**

- [ ] AI-generated business summary for selected date range
- [ ] Recommendation cards tied to concrete follow-up actions
- [ ] Clear separation between measured facts and AI interpretation
- [ ] Insight logging for prompt, inputs, and generated outputs

### 10.3 Realtime Experience

**Goal:** Reduce manual refresh for high-value vendor and customer workflows.

**Deliverables:**

- [ ] Supabase Realtime for customer order status updates
- [ ] Live vendor order feed or status refresh without page reload
- [ ] Inventory synchronization for vendor product views
- [ ] In-app notifications or badges for new orders and fulfillment changes

### 10.4 Worker Completion and Notification Preferences

**Goal:** Harden the operational automation that now exists and give users control over resulting notifications.

**Status:** Backend implementation complete — persisted operational-alert preferences, durable notification leases, and replay-safe low-stock alert processing exist. Preference settings UI and live provider-delivery proof remain open.

**Deliverables:**

- [x] Implement payment reconciliation processor logic
- [x] Implement low-stock alert processor logic
- [x] Implement stale order cleanup processor logic
- [x] Persist and apply notification preferences for vendor operational alerts
- [ ] Expose operational-alert preference controls in vendor settings
- [x] Add durable cross-instance email job idempotency store

**Phase 10.1–10.4 eventual completion criteria (open product scope):**

- Vendor dashboard has currency-correct metrics and the selected reporting views
- At least one AI-generated insight references computed metrics and links to an action
- Realtime order updates work in both vendor and customer flows
- All three worker scheduled processors run real business logic
- Operational notifications can be enabled or disabled per vendor

### 10.5 Low-Idle Worker Redesign

The worker modes are implemented. M1 verified scheduled reconciliation in the selected test environment. Further redesign depends on measured needs.

**Implemented:**

- [x] Demo Cloud Scheduler calls authenticated internal API endpoints for reconciliation, low-stock alerts, and stale-order cleanup; those endpoints execute shared application use cases directly.
- [x] The `gcp/` demo Terraform composition omits Redis and the always-on worker VM.
- [x] Worker `consumer`, `scheduler`, and `all` modes separate consumer and in-process cron responsibilities.
- [x] Cron definitions and registration live in `backends/worker/src/scheduler.ts`, called conditionally by `main.ts`.
- [x] Scale delegates scheduled automation to its worker. Portainer schedules it on the worker itself. Both have a separate email consumer.
- [x] The demo keeps queue delegation disabled; local/Portainer deployments can run in-process cron while scale uses Cloud Scheduler.
- [x] A dedicated consumer is optional by environment and justified today by scheduled automation in scale/Portainer.

External email verification remains deferred.
Revisit queue topology only for measured latency, reliability or cost requirements. Avoid reimplementing
already separated scheduler/consumer modes.

See [deployment profiles and costs](../infra/terraform/README.md#deployment-profiles-and-costs)
for conditional free allowances, the existing-host cost model, and the paid scale
idle floor. No profile guarantees zero total installation cost.

---

## Phase 11: Observability, Security, and Production Readiness

**Goal:** Make critical flows observable, debuggable, and secure enough for serious preview or staging usage.

### 11.1 New Relic Foundation

**Epic Definition:**

- **Problem:** Current diagnostics depend too much on raw logs and manual investigation.
- **Primary User:** Platform operator / developer
- **Outcome:** Critical requests and jobs can be traced through the system with useful context.

**Deliverables:**

- [x] Standardize request and correlation IDs for the checkout API, reconciliation and queued order emails. See [checkout diagnostics](CHECKOUT_DIAGNOSTICS.md).
- [x] Export aggregate operator counts and source availability for an optional [private textfile collector](OPERATIONS.md#connect-an-existing-monitor).
- [ ] Review export cost and privacy before enabling New Relic APM for the NestJS API
- [ ] Add New Relic browser monitoring to both Next.js apps
- [ ] Instrument worker lifecycle, job execution, retries, and failures
- [ ] Document local/dev-safe configuration for observability tooling

### 11.2 Operational Dashboards and Alerts

**Goal:** Turn telemetry into usable operator workflows.

**Deliverables:**

- [ ] Dashboard for API latency, error rate, and throughput
- [ ] Dashboard for checkout, order creation, webhook handling, and email delivery
- [ ] Dashboard for queue depth, worker failures, and retry volume
- [ ] Alerts for checkout degradation, payment webhook failures, and worker processor failure spikes
- [ ] Runbook links from dashboards or docs to likely remediation steps

### 11.3 Application security review

**Goal:** Review access controls, input validation and dependency checks for the supported application flows.

**Deliverables:**

- [ ] Rate limiting review for public and sensitive API endpoints
- [ ] CSP and security-header pass for frontends and API
- [ ] Input sanitization review for AI-assisted and user-generated content paths
- [ ] Dependency vulnerability scan integrated into the release checklist
- [ ] Basic abuse review for tool-enabled AI actions

### 11.4 Testing and Documentation Completion

**Goal:** Make the roadmap deliverables reproducible and explainable.

**Deliverables:**

- [ ] E2E coverage for checkout, order management, storefront publish, and one copilot flow
- [ ] Load-test plan for checkout and order list endpoints
- [ ] Troubleshooting guide for API, worker, and realtime flows
- [ ] Deployment and observability runbook
- [ ] Demo script and sample data set for key product flows

**Completion Criteria:**

- A single checkout can be traced across frontend, API, webhook, queue, and worker surfaces
- Critical alerts are configured and test-triggered at least once
- Security review items for the active scope are documented and closed or explicitly deferred
- Core flows have reproducible test instructions and at least one e2e path each
- The project is demo-ready with operator-facing dashboards and runbooks

---

## Parked Backlog: Blockchain and Experimental Web3 Features

Blockchain remains part of the long-term exploration space, but it is intentionally parked until
the AI, storefront, analytics, operational, and observability roadmap is complete.

### Parked Items

- [ ] Smart contract development for fundraising and rewards
- [ ] Wallet connection and contract interaction UI
- [ ] Crypto checkout path
- [ ] Token issuance and investor flow
- [ ] Token-based rewards and redemption system

### Re-entry Criteria

Do not pull blockchain work back into the active roadmap until all of the following are true:

- [ ] Phase 0.5 CI/CD and preview environment baseline is complete
- [x] Phase 7.4 worker processors are complete
- [ ] Phases 8-11 each have at least one demoable outcome shipped
- [ ] Observability for payments, queueing, and AI-assisted mutations is in place
- [ ] A concrete product reason exists for adding web3 complexity

---

## Success Metrics

### Milestone acceptance and retained phase criteria

Each phase should meet:

- [ ] All deliverables completed
- [ ] Relevant tests pass and cover the milestone's specified failure cases; use coverage reports to find gaps without treating a percentage as proof of correctness
- [ ] Documentation updated
- [ ] Code reviewed
- [ ] Deployed to the selected verification environment when the milestone requires runtime proof
- [ ] Demo-able

### Overall Project Success

- [ ] All user stories implemented
- [ ] Availability goals are defined for the selected environment and measured over a stated period
- [x] Define and measure [local demo performance budgets](COMMERCE_BENCHMARKS.md#local-demo-acceptance) (M3).
- [ ] Security review scope/results are recorded; formal compliance or penetration-test claims require separate evidence
- [ ] Critical AI-assisted and operational flows are observable and auditable
- [ ] Documentation complete
- [x] Publish the [sample screenshots and walkthrough](PORTFOLIO_DEMO.md) with the repository.

## Risk Mitigation

### Technical Risks

| Risk                         | Impact | Mitigation                                                                           |
| ---------------------------- | ------ | ------------------------------------------------------------------------------------ |
| Supabase limitations         | High   | Preserve adapter boundaries; validate provider constraints for the selected workload |
| Stripe Connect complexity    | Medium | Defer integration until vendor settlement is in scope; test that slice end-to-end    |
| Subdomain routing issues     | Medium | Use established patterns, test early                                                 |
| AI workflow correctness      | High   | Approval gates, audits, eval suite, scoped tools                                     |
| Observability noise/overhead | Medium | Standardize telemetry early, limit to critical flows first                           |
| Monorepo complexity          | Low    | Strong architecture, good tooling (Turbo)                                            |
| Performance at scale         | Medium | Measure baselines, profile hot paths, then optimize demonstrated bottlenecks         |

### Timeline Risks

| Risk                         | Impact | Mitigation                                         |
| ---------------------------- | ------ | -------------------------------------------------- |
| Feature creep                | High   | Strict scope management, keep epics bounded        |
| Underestimated AI complexity | Medium | Start with read-only tools, add writes after evals |
| Integration challenges       | Medium | Early proof-of-concepts, incremental rollout       |
| Observability adoption drag  | Medium | Start with private traces and aggregate alerts     |

## Notes

- This is a **portfolio project**, not production system (initially)
- Security is progressive, not all at once
- Timelines are estimates for part-time work
- Keep one product milestone active, with a small release/observability track alongside it
- Regular demos/checkpoints recommended
- Adjust plan based on learnings

## Next Steps

1. Keep account and payment flows behind Access. Repeat the [guest checks](PUBLIC_PORTFOLIO.md) after changes to public routes. Check the [vendor journey](PORTFOLIO_DEMO.md#check-vendor-onboarding) before inviting sellers.
2. Recheck the [operations report](OPERATIONS.md) after each approved upgrade. Preserve notification holds. Repeat the [M2 checkout checks](STRIPE_SETUP.md#private-checkout-acceptance) after payment changes.
3. Verify the private product image journey, check seller address visibility and confirm the Privacy Policy and Terms links. Repeat the [order walkthrough](PORTFOLIO_DEMO.md#check-order-progress-and-fulfillment) on the next private release.
4. Keep [deployment verification](#release-checks-outside-the-local-demo) separate from local demo acceptance.
5. Re-estimate at milestone boundaries. Pull additional Phase 8–11 work only after the active slice's exit criteria are met and its user value is explicit.
