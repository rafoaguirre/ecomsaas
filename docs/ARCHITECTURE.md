# EcomSaaS Architecture

> **Version:** 1.0.0
>
> **Last updated** December 28, 2026
>
> [M1](M1_RELEASE_PROOF.md) verified checkout and fulfillment on the test deployment. Backup, restore and rollback were rehearsed in isolation. Following [M3 local demo acceptance](COMMERCE_BENCHMARKS.md#local-demo-acceptance), [M4](IMPLEMENTATION_PLAN.md#active-delivery-milestones) focuses on the buyer and vendor journeys and reporting by currency. Live GCP validation and transactional email delivery remain separate tasks.

## Overview

EcomSaaS is a multi-tenant e-commerce platform that enables vendors to create and manage their own online stores with Stripe-backed checkout, clean architecture, and a pluggable payment gateway designed for future crypto integration.

The [public portfolio](PUBLIC_PORTFOLIO.md) is an opt-in hostname on the same storefront. It uses the [restricted catalog](../supabase/migrations/20261222000001_portfolio_catalog.sql), shared cart, Redis rate limits and a simulated checkout. Both private hosts require Cloudflare Access in this profile. Publication and rollback use the existing stack.

## Catalog reads and edits

Store owners opt in to public street and postal details with `metadata.showFullAddress`. The [public mapper](../backends/api/src/stores/dto/store.mapper.ts) returns only city, province and country unless the value is boolean true. The guest catalog stays locality-only. The [address migration](../supabase/migrations/20261228000002_seller_address_visibility.sql) restricts direct store reads to owners. Products check the active flag separately. The `buyer_store` computed field checks the saved order against the signed-in buyer and supplies store details for invoices even after deactivation.

The [catalog migration](../supabase/migrations/20261224000001_catalog_integrity.sql) filters active products and stores in `catalog_products_v1` before search, counts and pagination. It translates depleted tracked inventory to `OUT_OF_STOCK`. The restricted guest function adds its approved pairs and markers. Owner management continues to read hidden listings. Shopper responses omit inventory quantities, supplier fields and arbitrary metadata. The storefront verifies the seller and product together for page content and metadata. Private catalog requests fetch fresh data on each render. Checkout rechecks eligibility and quantity under lock.

The product lists and order histories use [shared page handling](../packages/api-client/src/pagination.ts). The storefront uses the catalog count. Scoped Supabase queries request one extra row to decide whether to show **Next**. Set the PostgREST row limit to at least 101 to support a full page of 100 orders and that extra row. They order by creation time and ID so ties produce stable pages. [Navigation links](../packages/ui/src/shadcn/ui/pagination.tsx) retain the page and filters across detail and print views. Catalog retries keep the validated offset. Changing a filter starts a new list. Pages use offsets, so inserts and deletions between requests can shift rows.

The settings form sends only changed fields and their original values. [UpdateStore](../packages/application/src/use-cases/stores/UpdateStore.ts) applies domain rules and passes the edit to the store repository. The [database operation](../supabase/migrations/20261229000001_store_settings.sql) locks the owned row, compares each edited field and merges changes into the current values. It checks address visibility independently of other metadata. Clients that omit original values get conflict checks against the store read during the request. A conflict returns HTTP 409 and the form retains the draft.

Product updates accept a partial set of fields. The dashboard also supplies the original form values in `expected`. The repository compares only the submitted fields against those originals, or against the authorized server snapshot for callers without a form baseline. The database locks the product in its original store, rejects conflicting changes with HTTP 409 via the API and preserves unrelated changes. An inventory or metadata edit compares the entire corresponding object.

Initial setup locks the authenticated vendor profile. The first hidden store and completion flag commit together. A retry returns the earliest existing store, even after a changed slug. Explicit store creation remains separate.

## Core Features

### 1. Multi-Tenant Store Management

- Vendors register and create customized online stores
- Storefront pages use `/stores/[slug]`, with marketplace listings and product detail routes
- Wildcard subdomain routing remains planned; the current Next.js middleware refreshes auth sessions
- Store configuration uses forms; AI chat remains planned

### 2. Product & Subscription Management

- Product catalog management, inventory tracking, and order management
- Multi-vendor cart support in the marketplace
- Subscription domain models exist; recurring billing and customer subscription management remain planned

### 3. User Roles & Access

**Vendors:**

- Manage own store
- Manage product listings; subscription billing remains planned
- View basic live dashboard counts/revenue and manage orders; comprehensive analytics remain planned
- Vendor/customer roles share the underlying account model; purchasing and inventory automation remain separate workflows

**Customers:**

- Browse marketplace
- Shop from multiple vendors in single cart
- Order tracking
- Subscription management remains planned

### 4. Payment Processing

**Traditional Payments:**

- Stripe PaymentIntent checkout
- Webhook-driven order confirmation with durable replay protection
- Subscription billing remains planned

**Blockchain & Token Features (Exploratory):**

- Crypto payments via Polygon remain an exploratory extension, not an active near-term roadmap item
- Store fundraising through token issuance is parked behind current product and operational priorities
- Rewards concepts remain part of the long-term backlog rather than the active delivery path

### 5. AI-Powered Management (Planned)

- Read-only vendor assistant with tenant-scoped tools and repeatable evaluations
- MCP remains a possible transport extension; `backends/mcp` has not been created
- Natural language store configuration
- Automated assistance for common tasks

## System Architecture

### High-Level Components

```mermaid
flowchart LR
  Vendor[Vendor Next.js app] --> API[NestJS modular API]
  Storefront[Storefront Next.js app] --> API
  Vendor --> Supabase[Supabase Auth and PostgreSQL]
  Storefront --> Supabase
  API --> Supabase
  API --> Stripe[Stripe]
  API --> Redis[Redis and BullMQ]
  Redis --> Worker[Node.js worker]
  Worker --> Supabase
  Worker --> Stripe
  Scheduler[Cloud Scheduler] --> API
```

This diagram shows the implemented components across deployment profiles. The GCP demo omits Redis and the worker VM, and Scheduler invokes authenticated internal API jobs directly. Scale and Portainer deployments use distinct automation and email queues consumed by the persistent worker. Scale Scheduler invokes API producers; Portainer can use the worker's in-process scheduler. The clients use Supabase for authentication, and some vendor server components also query database read models directly.

MCP, mobile clients, realtime product experiences, and blockchain integrations remain planned or parked. They are not deployed components of the current application. Client hosting is configured separately from the backend reference stacks.

### Technology Stack

#### **Frontend Applications**

- **Framework:** Next.js 15+ (App Router)
- **Language:** TypeScript
- **Styling:** Tailwind CSS + shadcn/ui
- **State Management:** Zustand / TanStack Query
- **Forms:** React component state and application form handlers; shared Zod schemas validate API inputs
- **Build:** Turbo (monorepo orchestration)

#### **Backend Services**

- **Main API:** NestJS (TypeScript)
- **MCP Server:** Planned, not yet present in the repository
- **Background Worker:** Node.js / TypeScript
- **API Documentation:** Swagger / OpenAPI
- **Testing:** Vitest

#### **Data Layer**

- **Primary Database:** Supabase (PostgreSQL)
- **Authentication:** Supabase Auth
- **Caching:** Redis adapter with in-memory fallback when Redis is absent
- **Message Queue:** BullMQ for Redis-backed environments; demo scheduled work executes directly
- **File Storage:** The API uses the [S3-compatible adapter](PORTAINER_DEPLOYMENT.md#product-image-storage) for approved public product artwork. Without it uploads are disabled. The guest demo uses bundled assets.

#### **Payments & Blockchain**

- **Payments:** Stripe today; Stripe Connect remains deferred
- **Blockchain:** Polygon (MATIC) — exploratory backlog only
- **Smart Contracts:** Solidity / Foundry scaffold retained for future work
- **Web3 Integration:** ethers.js / wagmi when the parked blockchain track is reactivated

#### **Infrastructure**

- **Cloud Provider:** GCP Terraform reference deployments (`infra/terraform/gcp` and `gcp-scale`)
- GCP uses Terraform for optional Cloudflare DNS. The Portainer test stack supports a remotely managed **Cloudflare Tunnel**.
- **CI/CD:** GitHub Actions
- **Secret Scanning:** Gitleaks in CI (`secret-scan` job + `.gitleaks.toml`)
- **Containers:** Docker
- The **GCP demo** uses Cloud Run and Cloud Scheduler. The **scale reference** adds Redis and a worker VM. **Portainer** runs Docker Compose on an existing host.

## Clean Architecture Implementation

This project follows Clean Architecture principles with clear separation between layers:

### Architectural Layers

```mermaid
flowchart TD
  Roots[API modules and worker startup] --> Application[application use cases and ports]
  Roots --> Infrastructure[infrastructure adapters]
  Transport[controllers and client HTTP adapters] --> Contracts[contracts]
  Infrastructure --> Application
  Infrastructure --> Domain[domain]
  Application --> Domain
  Contracts --> Domain
```

Arrows indicate source-code dependencies. Domain has no runtime dependencies. Application defines use cases and ports and depends only on domain. Contracts contain transport types and depend on domain. Shared infrastructure implements application ports and uses provider libraries. Nest modules and worker startup construct adapters and inject them into use cases.

### Dependency Rule and Enforcement

- Inner layers must not import outer layers or application frameworks.
- Root [`eslint.config.js`](../eslint.config.js) already restricts imports in domain, contracts, application, and infrastructure. Workspace lint runs in CI.
- API controllers map requests and responses. Composition roots own concrete adapter construction.
- ID generation is consumed through an application `IdGenerator` port and implemented by infrastructure.
- `OrderPlacementStore` expresses atomic stock reservation, reference allocation, and order persistence without exposing PostgreSQL transaction mechanics to the use case.

### Current Architecture Assessment

The source graph check in `scripts/ops/tests/architecture.test.mjs` enforces package direction, public exports and cycle detection. Stores and ownership share a persistence provider. Storage construction lives outside the storage interface.

- Nest authenticates requests, maps checkout input and verifies webhook signatures through the gateway. `StartCheckout` and `HandlePaymentEvent` orchestrate application ports. Clients consume shared contracts with minor-unit strings.
- `PlaceOrder` batches distinct active products. Placement checks eligibility and price again under lock. Explicit inventory changes compare the prior inventory. Renames omit inventory.
- Vendor transitions require paid orders except for pending cash. Manual cancellation, refunds and variant checkout are unavailable until their full workflows exist. Verified payment commands and stale cleanup own financial transitions.
- The [revenue query](../supabase/migrations/20261228000001_vendor_paid_revenue.sql) checks store ownership and counts each order on its first matching paid receipt. It returns current and previous totals by currency as text in minor units. The vendor dashboard uses integer arithmetic for changes and shows read failures separately from empty results.

Keep the modular API, optional worker, and Supabase Auth. Use one low-cost profile for routine release proof. Additional services or packages should follow demonstrated needs. These improvements support DRY, focused responsibilities, dependency inversion, and KISS without changing the core architecture.

### Shared vs App-Specific Code

**Shared Packages:**

- `packages/domain/` - Core domain layer: entities, value objects, enums (zero dependencies)
- `packages/contracts/` - API contracts, DTOs, shared protocol types (depends on domain)
- `packages/application/` - Business use cases (depends on domain)
- `packages/api-client/` - Shared HTTP client factory for frontend apps
- `packages/utils/` - Pure utility functions _(planned)_
- `packages/config/` - Shared configuration _(planned)_
- `packages/validation/` - Shared validation schemas (Zod)
- `packages/ui/` - Shared UI tokens, core style contracts, and platform adapters (`web`, `native`)
- `packages/infrastructure/` - Shared infra utilities

**App-Specific:**

- API feature adapters implement repositories and external provider access, composed through Nest modules.
- Frontends share the HTTP client factory and UI packages, use Supabase SSR auth, and retain some direct Supabase reads in server components.
- Worker adapters reuse shared infrastructure and invoke the same application recovery/alert use cases as internal API jobs.

## Monorepo Structure

```
ecomsaas/
├── backends/
│   ├── api/                    # Main NestJS API
│   └── worker/                 # Background job processor
├── clients/
│   ├── vendor/                 # Vendor management app (Next.js)
│   └── storefront/             # Customer storefront + marketplace (Next.js)
├── blockchain/
│   └── contracts/              # Solidity smart contracts
├── packages/
│   ├── domain/                 # Core domain layer (entities, value objects, enums)
│   ├── contracts/              # API contracts, DTOs, shared protocol types
│   ├── application/            # Shared use cases
│   ├── api-client/             # Shared HTTP client factory
│   ├── ui/                     # Shared UI tokens and adapters (web/native)
│   ├── validation/             # Shared validation schemas — Zod
│   └── infrastructure/         # Shared infra utilities
├── supabase/                   # Migrations and local Supabase config
├── infra/                      # Docker, scripts, and Terraform reference deployments/modules
├── docs/                       # Architecture, decisions, setup, and planning docs
└── scripts/                    # Build and deployment scripts
```

Planned but not yet created in the workspace:

- `backends/mcp/` for the vendor AI chat server
- `packages/utils/` and `packages/config/` for additional shared helpers/config

## Key Architectural Decisions

### 1. Multi-Tenancy and Store Routing

**Current implementation:** Store and product records carry tenant identifiers. API guards and ownership checks protect business operations. Public store pages use `/stores/[slug]`, and product pages use `/stores/[slug]/products/[id]`.

**Planned extension:** Store subdomains such as `{slug}.oursite.com` need wildcard DNS, host validation, tenant resolution, and routing tests. The current storefront middleware handles Supabase auth sessions and does not implement subdomain rewrites. Path-based routing remains the supported demo route.

### 2. Supabase for Authentication and PostgreSQL

**Decision:** Keep managed Supabase Auth and PostgreSQL. Repository/application ports isolate business use cases from provider SDKs.

- Both clients use Supabase SSR/session helpers.
- API JWT verification and role/ownership checks protect service-role database operations. Service-role access bypasses RLS, so application authorization remains required.
- Client-side database access uses user sessions and applicable RLS policies.
- Realtime product experiences remain planned. Supabase Edge Functions are not the scheduler runtime; GCP demo jobs use Cloud Scheduler and internal API endpoints.
- Storage uses the configurable S3-compatible adapter. Selecting another storage provider requires an explicit adapter/configuration decision.

### 3. NestJS for Main API

**Decision:** Use NestJS framework for API server in **modular monolith** pattern

**Modular Monolith Approach:**

- Single deployable application
- Organized into feature modules (Auth, Stores, Products, Orders, etc.)
- Each module is self-contained with clear boundaries
- Modules communicate via well-defined interfaces
- Easy to extract into microservices later if needed
- Benefits: Simpler deployment, shared code, easier transactions

**Module Structure Example:**

```
backends/api/src/
├── auth/             # Authentication module
├── stores/           # Store management
├── products/         # Product catalog
├── orders/           # Order processing
├── checkout/         # Stripe gateway and checkout/webhook orchestration
├── internal-jobs/    # Authenticated scheduled automation endpoints
└── common/           # Shared transport and authorization utilities
```

**Rationale:**

- Excellent TypeScript support
- Built-in support for clean architecture patterns
- Dependency injection out of the box
- OpenAPI documentation generation (Swagger)
- Easy testing with built-in utilities
- Modular architecture ready for microservices extraction
- REST API support (primary)
- Business endpoints use the `/api/v1/` prefix

### 4. Stripe Payment Gateway with Connect Deferred

**Decision:** Ship Stripe PaymentIntents first and keep Stripe Connect as a later extension.

**Current Implementation:**

- Stripe gateway implements the application payment port
- Multi-store carts create one order and PaymentIntent per store, paid sequentially
- Payment rows and webhook events are persisted for replay-safe processing
- Payment reconciliation and stale cleanup use transactional recovery operations
- The browser saves attempt IDs and serializes checkout across tabs with Web Locks on a secure origin. A buyer-scoped lookup recovers the order ID after a lost response. The server persists each order and fingerprint and uses a stable key for provider creation. Without a local attempt, My Orders can reopen the attached intent after buyer review. Shipping placement and correction share a buyer and store lock. The database compares item quantities across destinations. For a rejected attempt, a service-only record links its derived ID to the existing order, buyer and store. The buyer can review that order without claiming a receipt for the current cart. Each explicit submission rechecks the live payment and claims a short approval under the order row lock.
- Platform-level split payouts and Stripe Connect onboarding remain deferred

**Deferred Extension:**

- Vendor-level Stripe Connect onboarding
- Platform fee calculation
- Automatic fund distribution across vendors

### 5. Shared Domain Layer

**Decision:** Single source of truth for domain models

**Benefits:**

- Consistency across all apps
- Type safety (TypeScript)
- Business logic centralized
- Easier refactoring

**Trade-offs:**

- Changes affect all apps
- Need careful versioning
- Must maintain backward compatibility

### 6. Message Queue for Async Processing

The API and worker use the [BullMQ 6 adapter](../packages/infrastructure/src/queue/BullMQQueue.ts) with Redis. The [application scheduler](../backends/worker/src/scheduler.ts) uses Croner. Keep producers and consumers on the same queue release and follow the [upgrade checks](PORTAINER_DEPLOYMENT.md#queue-upgrade-and-rollback) before rollout.

**Use Cases:**

- Email notifications through shared handlers, the `EmailSender` port, and Resend/Console adapters
- Payment reconciliation, low-stock alerts, and stale-order cleanup in queued environments
- Demo scheduled jobs invoke the same application use cases directly
- Blockchain monitoring and inventory synchronization remain planned/parked workloads

**Rationale:**

- Prevents API timeout on long operations
- Retry logic built-in
- **Priority-based queuing** (critical jobs processed first)
- Cloud-agnostic (works on GCP, AWS, or any Redis instance)
- Easy to Dockerize for local development
- Monitoring and debugging tools (Bull Board)
- Scale API produces durable queue items, and the persistent worker consumes them

**Architecture Pattern:**

- Scale Scheduler calls the API automation producer. Portainer worker cron enqueues automation locally. Both workers can consume injected `ecomsaas` email jobs. The API polls the transactional order outbox every 30 seconds while active and after scheduled payment reconciliation. On request-based Cloud Run, allow for delays until the next scheduler invocation. Order events retry within [dispatch and lease limits](PORTAINER_DEPLOYMENT.md#order-email-holds). Held events preserve ordering.
- Standalone `backends/worker/` process consumes jobs via BullMQ Worker
- Worker can run as `consumer`, `scheduler`, or `all` via `WORKER_MODE`
- Scheduler mode uses croner for periodic jobs (payment reconciliation hourly, low-stock alerts daily, stale order cleanup daily)
- Low-stock alerts, stale-order cleanup, and payment reconciliation are executed as application-layer use cases with worker-side adapters
- `InMemoryQueue` fallback when Redis is not configured (local dev without Docker)
- Shared queue configuration in `packages/infrastructure/queue`
- Bull Board admin dashboard at `/admin/queues` (HTTP Basic Auth required, disabled without a password)
- Worker has graceful shutdown on SIGTERM/SIGINT, Docker Compose service with Redis health dependency

**Checkout diagnostics.** The API owns the request context and issues an opaque response ID to the private storefront. Application use cases return payment outcomes or report per-order reconciliation decisions. The API and worker translate these into [restricted JSON records](CHECKOUT_DIAGNOSTICS.md). They correlate verified events, orders and jobs using existing identifiers. The domain and application packages have no dependency on HTTP context, logging transports or a monitoring vendor.

### 7. Monorepo with Turborepo

**Decision:** Single repository for entire platform

**Benefits:**

- Shared code management
- Atomic commits across services
- Unified CI/CD
- Easier refactoring
- Consistent tooling

**Challenges:**

- Requires disciplined architecture
- CI/CD needs smart caching
- May need code ownership rules

## Data Model (High-Level)

### Core Entities

The source interfaces define the exact fields; this table summarizes their current
responsibilities without duplicating a second schema.

| Entity                                                                                   | Current responsibility                                                                                                                  |
| ---------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| [UserAccount](../packages/domain/src/entities/identity/UserAccount.ts)                   | Business identity, role, account state, and notification preferences; authentication credentials remain in Supabase Auth                |
| [VendorProfile](../packages/domain/src/entities/identity/VendorProfile.ts)               | Business information, user linkage, onboarding/verification state, and optional Connect identifier; Connect onboarding remains deferred |
| [Store](../packages/domain/src/entities/Store.ts)                                        | Vendor-profile ownership, slug, contact/address information, store type, and active state                                               |
| [Product](../packages/domain/src/entities/Product.ts)                                    | Store catalog entry, Money price, images, availability, optional inventory and variants; variant-selection UI remains deferred          |
| [Order](../packages/domain/src/entities/Order.ts)                                        | User/store ownership, reference, line items, totals, payment summary, fulfillment, notes, and status                                    |
| [Payment](../packages/domain/src/entities/Payment.ts)                                    | Provider-neutral payment ledger records linked to order and store                                                                       |
| [Subscription and CustomerSubscription](../packages/domain/src/entities/Subscription.ts) | Recurring-plan and customer-instance domain contracts; recurring billing and customer subscription APIs remain planned                  |

Blockchain wallets and tokens are parked concepts with no current domain entities.
The existence of an entity field does not imply that every related workflow or API
is implemented.

### Database Strategy

- **Supabase PostgreSQL** as primary database
- **Row Level Security (RLS)** protects frontend user-session database access. API service-role repositories bypass RLS and require explicit API authentication and ownership checks.
- **Migrations:** SQL files under `supabase/migrations`, applied with Supabase tooling or the documented operator procedure. `packages/infrastructure/database` provides client construction and shared serialization, not a migration CLI wrapper.
- **Upgrade validation:** PostgreSQL regressions under `test/db` exercise original/current schemas, recovery function permissions, and supported notification client contracts.

**Schema Organization (Clean Architecture):**

- **Domain Layer** (`packages/domain/`): Core entities (User, Store, Product)
  - Pure business logic, no database specifics
  - Framework-agnostic

- **Application Layer** (`packages/application/`): Use cases
  - Repository interfaces (ports)
  - No implementation details

- **Infrastructure Layer** (per app): Database adapters
  - API: Supabase client with direct DB access
  - Frontend: HTTP clients plus Supabase SSR auth and some direct server-side reads
  - Adapters implement repository interfaces
  - SQL schema and functions live under `supabase/migrations`; provider queries remain in adapters

- **Contracts** (`packages/contracts/`): DTOs & API protocol types
  - Used by controllers and client transport adapters; application use cases do not import contracts
  - Depends on domain entities (inward-pointing dependency)
  - Request/response shapes, pagination, error types

## API Design

### Implemented Routes

```text
/health                              # HTTP health and optional Redis status
/auth/me                             # Authenticated identity
/api/v1/users/me                     # User profile
/api/v1/vendors                      # Vendor profiles
/api/v1/onboarding/store             # Vendor store onboarding
/api/v1/stores                       # Store CRUD and discovery
/api/v1/products                     # Product CRUD and optional multipart image saves
/api/v1/products/images/config       # Vendor/admin read origin or null
/api/v1/orders                       # Customer order reads
/api/v1/stores/:storeId/orders        # Store order placement/management
/api/v1/stores/:storeId/checkout      # Per-store checkout
/api/v1/stores/:storeId/checkout/:orderId/recover  # Reopen or approve an attached payment
/api/v1/webhooks/stripe               # Stripe webhook
/internal/jobs/*                     # Authenticated scheduled automation
```

Subscription, generic payment, and blockchain API modules remain planned. Business routes are versioned under `/api/v1`; health, auth identity, and internal automation have explicit separate paths. A formal public API deprecation policy remains future work.

### Product image requests

The vendor editor continues to send JSON when the photo is unchanged. For a new photo it sends multipart form data with one JSON `product` field and one `image` file on the same create or update request. Replacing or removing the main photo requires `imageVersion`, the lowercase SHA-256 digest of the UTF-8 JSON serialization of the original gallery from the owner read. Removal uses JSON with `removeImage: true`. The API compares that version before writing an object and the database compares the gallery under lock before changing the row. An outdated photo edit returns 409. The old product signing route and direct client-supplied galleries are retired. See [storage configuration](PORTAINER_DEPLOYMENT.md#product-image-storage).

### Authentication

- **Strategy:** JWT tokens from Supabase Auth
- **Headers:** `Authorization: Bearer <token>`
- **Refresh:** Automatic with Supabase client
- **Scopes:** Role-based (vendor, customer, admin)

### Error Handling

The global Nest exception filter returns a flat response with `statusCode`, `message`, `timestamp`, and `path`. Domain errors also include `code` and optional `details`.

```json
{
  "statusCode": 404,
  "message": "Product with id 123 not found",
  "code": "NOT_FOUND",
  "timestamp": "2026-12-04T10:00:00Z",
  "path": "/api/v1/products/123"
}
```

## Security Considerations

### Deployment and recovery safeguards

The demo uses scale-to-zero Cloud Run with Google custom-domain mapping and
DNS-only routing. The scale reference uses DNS-authorized Certificate Manager
certificates behind Cloudflare. Terraform identities, runtime identities, and
the main-only GitHub deployment identity have separate responsibilities. See
`infra/terraform/README.md` for domain ownership and certificate-cutover steps.

Payment reconciliation persists its ledger observation and local state change
atomically. Stale cleanup resolves provider cancellation before releasing stock
and checks the current database state again under lock. Ambiguous payment setup,
processing payments, and late success against cancelled orders require
reconciliation/manual review rather than speculative inventory release.

Order creation commits stock reservation, reference allocation, and the order
aggregate in one database transaction. Failed reference allocation or item saves
roll back reservation. The Stripe checkout endpoint validates the payment method before reserving inventory. Direct orders can use other payment methods. Checkout preserves an order after an uncertain provider
setup error so its stock and payment outcome can be investigated. The versioned placement RPC records direct orders eligible for expiry in a service-only table. Existing orders without provider IDs retain stock. Before contacting Stripe to cancel, cleanup claims the order under a row lock. Unpaid Stripe orders cannot be confirmed manually. A successful claim fences unpaid fulfillment until cleanup or authoritative payment reconciliation completes.

Stale cleanup advances a stable creation-time and order-ID cursor through
bounded pages, including pages whose orders all remain reserved. The forward
payment recovery migration refreshes functions on databases that already
recorded the earlier migration versions.

Notification leases carry ownership tokens and distinguish pending work from
already delivered work. BullMQ defers busy jobs until the lease expires without
consuming ordinary failure attempts. Scheduler retries extend beyond the
low-stock notification lease. Provider ambiguity can still result in duplicate delivery.

[RecoverCheckout](../packages/application/src/use-cases/orders/RecoverCheckout.ts) checks an unpaid shipping correction against the buyer, stored purchase and attached Stripe intent. The [shipping migration](../supabase/migrations/20261225000001_checkout_shipping.sql) serializes new shipping checkouts for a buyer and store, comparing product quantities independently of the address. Corrections reuse the payment gate under the order lock. A changed fingerprint invalidates stale reviews and approvals. Existing rows need no backfill.

[CancelCheckout](../packages/application/src/use-cases/orders/CancelCheckout.ts) coordinates a private buyer request with Stripe and the [service-only database operation](../supabase/migrations/20261223000001_buyer_cancellation.sql). A short order lock serializes each step. A durable cancellation claim excludes new payment approvals while Stripe is contacted. Buyer and worker finalization share one transaction that checks the order again, releases the recorded stock and saves the cancellation once. Reconciliation holds an unresolved payment for review if the provider order reference is absent or inconsistent. The [support procedure](STRIPE_SETUP.md#buyer-cancellation-and-support) covers lost responses.

Apply all pending migrations through [commerce readiness](../supabase/migrations/20261229000002_commerce_readiness.sql) before the updated backend images.
The hosted API and production workers using Supabase require `backend_ready_20261229()` at startup. Portainer checks the same RPC before promotion. It verifies the earlier backend contract, function execution, table reads and the columns needed by dashboard queries and store updates. It also checks that row policies can call `auth.uid()`. Older images can still use their original checks.

The vendor form compares the rendered values and preserves the original database values for concurrency checks. For example, a browser can submit different line endings for an unchanged description. The [store settings function](../supabase/migrations/20261229000001_store_settings.sql) compares edited fields under a row lock. Editing an address or making it public checks both the original address and the visibility preference. Hiding the address checks only the preference. A stale field raises `PT409` so PostgREST returns HTTP 409 immediately. The repository maps this to a domain conflict and the vendor keeps the draft. A serialization error would cause PostgREST to retry the same stale comparison.

A mismatched Stripe capture leaves the order in `REVIEW_REQUIRED` payment
status and blocks fulfillment. Cleanup restores each product's recorded deduction
once. Ambiguous legacy reservations require manual review. Low-stock scans use a
stable cursor and continue processing other stores after a failed delivery.

The [operations command](OPERATIONS.md) runs separately from worker startup. Its
[database function](../supabase/migrations/20261226000002_operator_health.sql)
uses caller privileges and returns counts only. Its [Redis reader](../packages/infrastructure/src/queue/queue-health.ts)
takes bounded, read-only snapshots without constructing a producer or consumer.
The optional [host collector](../infra/monitoring/README.md) validates the worker output
and publishes private textfiles. The [monitoring project](../infra/monitoring/STACK.md)
runs separately and reads only those files. Prometheus evaluates alerts once.
Grafana queries Prometheus and Alertmanager groups notifications. Existing monitoring
installations can reuse the same rules and dashboard. Monitoring has no dependency on the checkout
request path or public health endpoint.

Scale and Portainer use distinct `ecomsaas` email and `ecomsaas-automation`
queues consumed by the persistent worker. Their API delegates with
`EMAIL_CONSUMER_ENABLED=false` and `AUTOMATION_QUEUE_ENABLED=true`. The demo
executes directly with in-memory email handling. Both notification RPC versions
remain available for upgrades and compatible backend rollback. Supported targets
use the original boolean client or the versioned-v2 JSON client. Earlier
unversioned JSON clients require patched images before rollback. Follow the
[upgrade procedure and target table](../infra/terraform/README.md#backend-upgrade-and-rollback).

The [commerce verification guide](M3_SECURITY_VERIFICATION.md) documents how the tests exercise API permissions, database policies and browser responses with synthetic data. Deployment-specific controls require separate verification.

### Current Security Measures

- Supabase Auth for authentication (local JWT verification via `jose`)
- TLS is configured in cloud reference infrastructure; live DNS/certificate activation still requires environment verification. Local development uses HTTP
- Environment variable management via ConfigService with startup validation
- Input validation (Zod schemas via `ZodValidationPipe`)
- SQL injection prevention (Supabase PostgREST)
- CORS, Helmet, rate limiting
- Body size limits (1MB JSON/URL-encoded)
- Ownership verification (centralized `OwnershipVerifier`)
- Graceful shutdown hooks
- CI secret scanning (Gitleaks)

### Additional security considerations

- Advanced RBAC (Role-Based Access Control)
- JWT validation hardening options:
  - Gateway/edge JWT verification for centralized policy enforcement
  - Request-scoped auth context propagation for strict RLS (`auth.uid()`) flows
- Security audit and penetration testing
- PCI DSS compliance for payments
- Expand dependency vulnerability scanning beyond the current dependency-change CI audit
- Validate the scale reference Cloud Armor policy in a deployed environment
- Security headers (CSP, HSTS, etc.)
- Data encryption at rest
- Comprehensive audit logging

## Development Workflow

### Local Development

1. Clone monorepo
2. Install dependencies: `pnpm install`
3. Setup local Supabase (or use cloud instance)
4. Configure environment variables
5. Run all apps: `pnpm dev`
6. Access:
   - API: `http://localhost:3000`
   - Vendor App: `http://localhost:3002`
   - Marketplace: `http://localhost:3001`

### Environment Configuration

**Principle:** Code remains identical across all environments; only secrets/config change

```
.env                           # Package-local defaults
.env.local                     # Package-local overrides
```

Backend bootstrap loads `.env` and then `.env.local`; shell-provided values retain precedence. Environment-specific cloud values are injected through deployment configuration and the explicit secrets preload. Files such as `.env.staging` or `.env.production` are not automatically selected by backend bootstrap.

```text
portainer-build.env.example     # Registry and build platform only
portainer.env.example           # Runtime settings for Compose or Portainer
```

**Secrets Management:**

- Local: `.env` files
- Cloud: Infisical (via provider adapter), with room for additional providers
- Wrapper in `packages/infrastructure/secrets` abstracts provider
- Startup bootstrap preloads required keys once and injects typed runtime config
- Optional env projection is explicit/allow-listed (not bulk export of all secrets)

**Local Development Infrastructure:**

- Root `docker-compose.yml` runs authenticated Redis on host loopback and a standalone worker. Use the [local Redis setup](../README.md#local-infrastructure-optional) before starting the services.
- Supabase local services are managed separately with Supabase tooling; a configured hosted project is another option.
- The [backend-only template](../docker-compose.ecomsaas.local.yml) runs the API, Redis and worker. Only the API publishes a host port, bound to loopback.
- Run the Next.js clients and API through workspace development commands when using the local development setup. Configure worker credentials before exercising database/provider-backed processors.

### Testing and Verification

- Vitest covers domain rules, application workflows, adapters, backend components and both Next.js clients.
- API HTTP e2e tests run under `backends/api/test/e2e`.
- PostgreSQL migration/recovery tests under `test/db` cover upgrade paths and supported notification contracts. The frozen earlier unversioned JSON client regression proves that it needs a patched v2 image before rollback.
- CI starts actual API/worker container commands and exercises HTTP startup and Redis-backed work with synthetic external-service credentials.
- Terraform checks initialize without a backend and validate all six stack layers. Delivery tests cover traffic promotion, digest verification, and rollback-pinned services.
- The [M1 evidence](M1_RELEASE_PROOF.md) covers one deployed browser purchase and isolated recovery. See [guest and private verification](PUBLIC_PORTFOLIO.md#milestone-verification) and [M2 checkout acceptance](STRIPE_SETUP.md#private-checkout-acceptance).

### Current Deployment Pipeline

```mermaid
flowchart TD
  PR[Pull request] --> Checks[CI and Terraform checks]
  Main[Push to main] --> MainCI[CI for exact main commit]
  MainCI -->|Opt-in automatic rollout| Deploy[Demo API deployment workflow]
  Manual[Manual dispatch on main] --> Deploy
  Deploy --> Gate[Verify successful CI and current main SHA]
  Gate --> Image[Build and publish API image]
  Image -->|Publish only| First[Terraform creates initial service by digest]
  Image -->|Deploy| Revision[Deploy immutable digest with zero traffic]
  Revision --> Verify[Verify revision digest then promote traffic]
  Verify --> Pins[Verify serving digest and update release pins]
```

[`.github/workflows/deploy.yml`](../.github/workflows/deploy.yml) defaults to manual `publish-only` for a [first deployment](../infra/terraform/README.md#first-demo-deployment). Select `deploy` to update an existing service. Automatic promotion requires `GCP_DEMO_AUTO_DEPLOY=true`. Both paths require the current main commit and successful push CI. The workflow does not deploy the two clients, apply Terraform, or migrate the database. Scale and Portainer rollout remain explicit operator procedures.

Prepare pending database migrations before allowing new backend images to deploy. Follow the [consumer-drain, migration, release-pair, and supported rollback procedure](../infra/terraform/README.md#backend-upgrade-and-rollback). Main CI success alone does not perform those operator steps.

A staging-to-production promotion pipeline with manual approval is a future capability. Live GCP IAM, DNS/TLS activation, environment health and capacity still need verification.

## Local Hosting Strategy (Alternative to GCP)

The [Portainer test stack](PORTAINER_DEPLOYMENT.md) runs six services. The storefront, vendor dashboard, API and worker use four image digests from one reviewed commit. Redis holds queue state. The [Stripe test listener](PORTFOLIO_DEMO.md#stripe-test-listener) forwards sandbox events internally and shares the signing secret with the API through an in-memory volume.

The two Next.js servers read their public settings at runtime. Server requests use the private API. Browser checkout uses a [same-origin route](../clients/storefront/src/app/api/v1/[...path]/route.ts) on the storefront. The storefront loads [approved external images](PORTAINER_DEPLOYMENT.md#storefront-image-origins) directly in the browser and optimizes only bundled artwork.

A host proxy can serve the web apps over HTTPS through loopback. The optional [Cloudflare Tunnel](PORTAINER_DEPLOYMENT.md#optional-cloudflare-tunnel) adds a seventh service. It reaches the two web apps on the edge network. Configure Access before publishing either hostname and keep the API private.

### Backend-only deployment

The [backend-only setup](../README.md#backend-only-portainer-deployment) runs three services. It requires separate client hosting and webhook delivery. See [deployment profiles and costs](../infra/terraform/README.md#deployment-profiles-and-costs) for the tradeoffs between an existing host and GCP.

## References

- [Clean Architecture - DrunknCode](https://medium.com/@DrunknCode/clean-architecture-simplified-and-in-depth-guide-026333c54454)
- [Clean Architecture Explained - Rafael](https://medium.com/@rafael-22/the-clean-architecture-i-wish-someone-had-explained-to-me-dcc1572dbeac)
- [Clean Architecture - GDG VIT](https://medium.com/gdg-vit/clean-architecture-the-right-way-d83b81ecac6)
- [Conventional Commits](https://www.conventionalcommits.org/)
- [Turborepo Documentation](https://turbo.build/repo/docs)
- [NestJS Documentation](https://docs.nestjs.com/)
- [Supabase Documentation](https://supabase.com/docs)
