# Technical Decisions Summary

> Quick reference for the architectural decisions shaping the current implementation and near-term roadmap.

The [M1 test release](M1_RELEASE_PROOF.md) verified checkout, fulfillment and isolated recovery. The [active roadmap](IMPLEMENTATION_PLAN.md#active-delivery-milestones) tracks the verified M1.5 guest and private flows, M2 checkout recovery, M3 operational visibility and M4 commerce polish and read-only assistance. It separates implementation from deployed verification.

## Core Technology Decisions

### Message Queue: **BullMQ**

Use BullMQ 6 with the supported Bull Board 8 adapter. The [queue upgrade guide](PORTAINER_DEPLOYMENT.md#queue-upgrade-and-rollback) covers the Redis transition. This pairing uses a maintained cron parser and keeps dashboard statistics compatible with the queue backend API.

- ✅ Priority-based queuing
- ✅ Cloud-agnostic (works on GCP, AWS, any Redis)
- ✅ Easy to dockerize
- Architecture: scale-oriented environments keep API-enqueued jobs → Worker processes them, while the low-cost demo now runs the current cron-driven automation through authenticated internal API jobs
- **Implemented:** `BullMQQueue` adapter in `packages/infrastructure/queue` with single-worker dispatch map, retry/backoff
- **Admin:** Bull Board dashboard at `/admin/queues` (HTTP Basic Auth in every environment, disabled without a password)
- **Fallback:** Graceful degradation to `InMemoryQueue` when Redis is not configured
- Portainer and `gcp-scale/` keep Redis-backed BullMQ. The low-cost `gcp/` Terraform configuration runs without Redis.

### Email: **Resend**

- Clean REST API with batch support
- `EmailSender` port in application layer, adapters in infrastructure
- **Implemented:** `ResendEmailSender` (production) + `ConsoleEmailSender` (dev fallback)
- **Templates:** Order confirmation, status update — pure functions with HTML escaping
- **Reliability:** order emails and worker-driven operational emails use a durable notification-delivery store for cross-instance idempotency
- **Async direction:** scalable deployments can keep BullMQ-backed email delivery; the low-cost demo deployment does not assume Redis-backed durability for the current cron-driven automation path
- Without `RESEND_API_KEY`, the console sender simulates delivery and logs only generated message IDs. External delivery testing remains deferred.

### Background Worker: **Standalone Node.js + croner**

- Lightweight standalone process (no NestJS overhead) in `backends/worker/`
- Shares Redis with the API. The persistent worker consumes `ecomsaas-automation` for scheduled jobs and `ecomsaas` for email delivery jobs. The API relays order events from a transactional outbox.
- **Cron scheduler:** `scheduler.ts` uses croner for local/self-contained periodic job enqueuing. GCP uses Cloud Scheduler against authenticated API automation endpoints.
- **Schedules:** Payment reconciliation (hourly), low-stock alerts (daily @ 06:00 UTC), stale order cleanup (daily @ 03:00 UTC)
- **Runtime modes:** `WORKER_MODE=consumer|scheduler|all` allows the worker package to run only the BullMQ consumer, only the in-process scheduler, or both
- **Processors:** reconciliation, alerting, and cleanup all run real application-layer use cases
- **Shutdown:** Graceful SIGTERM/SIGINT handling — stops crons, drains worker, closes queue
- **Docker:** Dedicated Compose service with Redis health dependency
- The GCP demo runs scheduled work directly in the API. Scale and Portainer keep persistent queue consumers.

### Payment Processing: **Stripe PaymentIntents First**

- Current checkout uses Stripe PaymentIntents with webhook-driven confirmation
- Payment events and webhook replays are persisted for durable idempotency
- Stripe Connect onboarding and payout splitting remain deferred
- Checkout creates a separate order and PaymentIntent per store. A browser attempt ID, server purchase fingerprint and stable provider key support retries. After storage loss, [My Orders](STRIPE_SETUP.md#interrupted-payments-and-upgrades) requires the buyer to review the original reservation before resuming its attached intent.

### Recovery and Delivery Boundaries

- Order placement reserves stock, allocates its reference, and writes the aggregate in one PostgreSQL transaction. Replaying a committed placement ID returns the existing order. A failure allocating the reference or saving items rolls the reservation back. An uncertain Stripe setup failure keeps the placed order and reservation available for investigation.
- A refused shipping attempt remains refused after the original order settles. The [shipping migration](../supabase/migrations/20261225000001_checkout_shipping.sql) records only identifiers and returns a conflict result so the transaction commits before the API responds with HTTP 409. A new purchase requires a new attempt. Preserve these records on rollback.
- Reconciliation commits the payment observation, order/payment transition, and ledger row in one PostgreSQL RPC. Compare-and-set checks cover both order and payment state; retries can repair historical paid orders missing their ledger entry.
- Stripe reconciliation and signed webhooks compare the captured amount and currency with the order. A mismatch preserves the receipt, sets `REVIEW_REQUIRED` and blocks fulfillment until a verified matching payment resolves it.
- Cancellation restores only the quantity deducted at placement, including zero for untracked products. Orders without reliable reservation evidence remain held. Low-stock scans page by product ID and report failures after attempting independent stores.
- [Buyer cancellation](STRIPE_SETUP.md#buyer-cancellation-and-support) reuses the durable cleanup claim and recorded inventory debits. The private API checks the buyer and purchase under lock at each step. Provider calls run outside database transactions. An uncertain response retains the claim until verified recovery.
- Before attempting provider cancellation, stale cleanup claims the placed order and fences unpaid fulfillment. Paid reconciliation can resolve a claim. For a missing provider ID, migration `00006` requires a service-only direct-placement receipt. Historical metadata and rollback clients cannot mint that receipt. Ambiguous cases retain stock for investigation.
- Notification claims distinguish `claimed`, `already_sent`, `busy` and an order email [review hold](PORTAINER_DEPLOYMENT.md#order-email-holds) (`held`). A busy lease is retried after expiry; a lease token fences writes by superseded workers. These controls provide retryable delivery, not an exactly-once guarantee across an external email service.
- Apply all migrations through `20261229000002` before deploying new backend images. The hosted API, worker and Portainer deploy command require `backend_ready_20261229()` to verify the database contracts of both clients and the backend. Keep earlier probes on rollback. Notification RPC execution is restricted to `service_role`. The legacy claim RPC retains its boolean return and new consumers call `claim_notification_delivery_v2`. Drain consumers before upgrading or rolling back, especially when repairing an installation of the earlier JSON-returning claim RPC. See the [upgrade procedure](../infra/terraform/README.md#backend-upgrade-and-rollback).
- Supported notification rollback contracts are the original boolean client and the versioned-v2 JSON client. Earlier images expecting JSON from the unversioned legacy RPC require a patched v2 image. Record the exact image digests and matching queue configuration using the [rollback target table](../infra/terraform/README.md#supported-rollback-targets).
- Reconciliation covers historical failed Stripe intents and persists retryable transitions back to pending. A provider failure is reported after independent orders have been processed. Direct electronic orders are server-marked as payment setup not started so stale cleanup can release them safely. Ambiguous checkout setup remains reserved for investigation.
- Migration `20261204000005_payment_recovery_upgrade.sql` refreshes recovery functions for databases that recorded earlier versions. Stale cleanup scans stable cursor pages through retained orders so skipped reservations cannot hide later eligible orders behind the database response limit.
- Scale Scheduler invokes the API to enqueue automation on `ecomsaas-automation`. The Portainer worker enqueues its own cron jobs. A persistent worker consumes it and the separate `ecomsaas` email queue. Demo jobs execute directly and keep their zero-instance Cloud Run minimum. Shared email handlers preserve payload compatibility across API and worker.
- Optional secrets already supplied in the environment do not require remote lookups. Missing Infisical keys are treated as absent; authentication, permission, and transport failures still abort startup.
- The GCP deployment identity trusts only the main deployment workflow. Image publication follows successful exact-commit CI and runtime dependency smoke checks. Feature branches do not receive Cloud Run deployment credentials. The initial image can be published independently of service creation. Automatic deployment requires explicit opt-in.

### Subdomain Routing: **Planned Next.js Middleware**

- **Current:** storefront pages use `/stores/[slug]` and `/stores/[slug]/products/[id]`. Middleware refreshes Supabase sessions and does not extract store subdomains.
- **Planned:** evaluate subdomain-to-store rewrites when the storefront routing epic is scheduled, with local and deployed DNS/TLS coverage.
- Keep the current path-based route for the initial commerce release proof.

### MCP Server: **AI Chat Interface**

- **Status:** Planned, not yet implemented in this repository
- Vendors query API data via natural language
- Start with read-only, tenant-scoped store questions and repeatable evaluations after the commerce milestones.
- Mutating tools, subscriptions, schedules, and configuration changes remain later scope requiring preview, approval, and audit behavior.
- Reuse existing application/API boundaries. Create a separate MCP service only when the selected integration requires it.

### File Storage

- [Product writes](../backends/api/src/products/products.controller.ts) accept one file through the authenticated API. The API checks ownership, decodes a bounded still image and stores a newly encoded WebP using `S3Storage`. This keeps write credentials, filenames and photo metadata out of the catalog. Only the configured public read base and generated key form the saved URL.
- The product presign endpoint and direct JSON gallery writes have been retired. Direct uploads could bypass content checks. The general storage adapter retains signing support for other uses. Without [configured storage](PORTAINER_DEPLOYMENT.md#product-image-storage), product saves without a file still work.
- **Planned local integration:** MinIO is compatible with that S3 interface but is not included in the root `docker-compose.yml`.
- Supabase Storage and Google Cloud Storage are not implemented storage adapters. Deployed verification with the selected provider remains pending.

### Real-Time Features: **Supabase Realtime**

- **Status:** planned product integration. Current order views use ordinary reads and refresh/revalidation paths.
- Candidate uses are order status updates, inventory synchronization, and live notifications.
- Add subscriptions only after the critical commerce flow has release proof and operational visibility.

### Database Migrations: **Supabase CLI and Versioned SQL**

- Versioned SQL lives in `supabase/migrations/` and is applied through the Supabase CLI/operator workflow.
- `packages/infrastructure/database` exports a Supabase client factory and a separate SQL interface/stub. It does not wrap the migration CLI.
- Recovery changes require forward migration coverage for previously recorded schema versions and the documented drain/upgrade/rollback procedure.

### Supabase Client vs SQL Database Interface

- **`Database` interface** (`packages/infrastructure/database/Database.ts`): Raw SQL
  abstraction (`query`, `execute`, `beginTransaction`) with an in-memory stub.
  PostgreSQL/MySQL adapters are not implemented, and production repositories do not use this interface.
- **`createSupabaseClient`** (`packages/infrastructure/database/SupabaseClient.ts`):
  Factory for `@supabase/supabase-js` client. Used in repository implementations
  for standard CRUD via PostgREST (`client.from('table').select()`).
- **Decision**: Repository implementations use the Supabase JS client directly through
  NestJS DI (`SUPABASE_CLIENT` token). They do NOT implement the SQL `Database`
  interface. The two coexist for different use cases.
- **Rationale**: The Supabase JS client is PostgREST-based, not raw SQL. Forcing it
  into the SQL interface would create a leaky abstraction. Repositories speaking the
  Supabase query builder API is more natural and type-safe.

### Clean Architecture & Database

- **Domain:** pure entities, models, and value objects with no runtime dependencies.
- **Application:** framework-independent use cases and ports, depending only on domain.
- **Infrastructure:** provider adapters implement application ports. Nest modules and the worker compose them with use cases.
- **Clients:** shared HTTP clients call the API for business mutations. Some server-rendered dashboard/order reads use Supabase directly under user-session RLS and remain coupled to the database schema.
- **Enforcement:** root ESLint rules restrict inward package imports. The API's service-role repositories bypass RLS, so API authentication and ownership checks remain essential. Request-scoped user JWT propagation is not implemented.
- Application use cases coordinate checkout and payment events. Clients share transport contracts. Store-scoped paid totals come from a database reporting function.

### Caching: **Redis**

- Intended uses include product catalogues and frequently accessed endpoints; the adapter's presence alone does not establish a measured cache benefit.
- **Implemented:** `RedisCache` adapter in `packages/infrastructure/cache` (ioredis, key namespacing, TTL, mget/mset)
- **Fallback:** Graceful degradation to `InMemoryCache` when Redis is not configured
- The scale reference uses Redis. The low-cost GCP demo uses the in-memory fallback.

### ID Generation Boundary

- **Current:** `PlaceOrder` consumes an `IdGenerator` application port
- **Implementation:** Infrastructure provides `packages/infrastructure/id-generator` adapter
- **Architecture rule:** Application use cases consume ID generation through a port
  to keep responsibilities separated (SRP/Clean Architecture)

### Environment Management

- **Principle**: Code identical across environments
- **What changes**: Only secrets/configuration
- **Local**: .env files
- **Cloud**: Infisical (primary), with provider abstraction in infrastructure
- **Runtime pattern**: preload required secrets at startup, cache in-process, inject typed config
- **Policy**: avoid blind global export of all secrets to `process.env`; attach only explicit keys when needed
- **CI enforcement**: Gitleaks secret scanning in `.github/workflows/ci.yml` with tuned allowlist in `.gitleaks.toml`

### API JWT Validation Strategy (Supabase)

- The API defaults to `SUPABASE_JWT_MODE=jwks` for ES256. A single verifier caches the project's public keys and checks the issuer, audience, authenticated database role, expiry and subject. Legacy projects explicitly select `hs256` and supply `SUPABASE_JWT_SECRET`. Verification never falls back across algorithms.
- Each client uses a separate cookie namespace and an explicit email callback. See the [Supabase Auth runbook](SUPABASE_AUTH.md).
- **Guard**: `SupabaseAuthGuard` extracts role from `app_metadata.role` in JWT payload.
- **Future improvements**:
  - Gateway/edge-level JWT validation for centralized auth enforcement.
  - Request-scoped auth context propagation to support strict RLS flows relying on `auth.uid()`.

### API Architecture: **Modular Monolith (NestJS)**

- Single deployable app
- Feature modules (Auth, Stores, Products, Orders)
- Clear module boundaries
- Preserve the modular monolith while proving the current commerce flow. No service split is required by the active milestones.
- **API Style**: REST (no GraphQL for now)
- **Versioning**: public business routes and Stripe webhooks already use `/api/v1`; health and automation use `/health` and `/internal/jobs/*` respectively.

### Backend Worker Architecture

- Worker: Dedicated BullMQ consumer and/or cron scheduler, depending on runtime mode
- API: Produces user-triggered jobs and exposes authenticated internal automation endpoints for scheduler-driven flows
- Shared queue configuration in packages
- Alternative: API could handle both producing & consuming, but the current split keeps queue concerns isolated

### Testing Strategy

- Understood as part of every phase
- Unit tests: Domain & application layers
- Integration tests: API endpoints
- HTTP e2e tests: API flows
- PostgreSQL regression tests: migration upgrades, recovery transactions, RPC permissions, and supported rollback contracts
- Container checks: build the three backend Dockerfiles and exercise their default commands
- Both the [storefront](../clients/storefront/package.json) and [vendor dashboard](../clients/vendor/package.json) have Vitest suites. The [M2 record](STRIPE_SETUP.md#private-checkout-acceptance) distinguishes deployed browser checks from isolated failure simulations.

## Deferred Decisions

### SEO Optimization

- Basic meta tags in initial implementation
- Advanced SEO (Open Graph, structured data, sitemaps) → Later phase

### Blockchain Implementation Details

- Wallet connection UX
- Gas fee handling
- Testnet vs mainnet deployment
- → Detailed design only after the parked blockchain backlog is explicitly reactivated

### Observability Platform

- Use [private Prometheus rules](../infra/monitoring/README.md) first. The host can reuse the existing worker command without adding a public endpoint, application SDK or external account. This requires independent supervision of the collector and evaluator.
- New Relic remains a candidate for APM and browser monitoring after cost and privacy review.
- [Checkout diagnostics](CHECKOUT_DIAGNOSTICS.md) use a restricted JSON writer. The generic console tracer accepts arbitrary attributes and error text, so it is unsuitable for payment payloads. Keep request context in the API and report normalized outcomes across application boundaries.
- Existing order and event identities support correlation without changing queue payloads. Display references can repeat between stores. A best-effort batch read links committed outbox events to internal orders independently of delivery.
- A private checkout trace passed with simulated delivery. Start with [read-only aggregate metrics](OPERATIONS.md) in the existing worker image. Hosted collection, dashboards, alert delivery and performance baselines remain planned. Review account cost and data handling before enabling any export.

### API Compatibility

- Preserve existing `/api/v1` contracts and add consumer-facing regression coverage for changed response shapes.
- Introduce another public version only when a concrete incompatible change requires it.

## Local Development Setup

### Docker Compose Services

The root `docker-compose.yml` starts authenticated Redis and a worker. Run the API and both frontends through the workspace development commands. Configure worker credentials before running provider-backed jobs.

### Ports

- API: `localhost:3000`
- Storefront: `localhost:3001`
- Vendor: `localhost:3002`
- Redis at `127.0.0.1:6379` requires the [local Compose password](../README.md#local-infrastructure-optional).
- Worker: no HTTP listener

## Shared Packages Structure

```
packages/
├── domain/              # Core entities, value objects, enums (zero deps)
├── contracts/           # DTOs, API protocol types (depends on domain)
├── application/         # Use cases and port interfaces
├── api-client/          # Shared HTTP client factory (createApiClient)
├── ui/                  # React components (shadcn + Tailwind)
├── utils/               # Pure utilities (planned)
├── config/              # Configurations (planned)
├── validation/          # Zod schemas
└── infrastructure/      # Infra utilities
    ├── logger/          # Logging (Pino adapter)
    ├── secrets/         # Secret management
    ├── http/            # HTTP client
    ├── cache/           # Cache interface + Redis adapter (in-memory fallback)
    ├── queue/           # JobQueue interface + BullMQ adapter (in-memory fallback)
    ├── database/        # Supabase client factory + SQL interface/stub
    ├── storage/         # S3-compatible and in-memory adapters
    └── tracing/         # Commerce events and generic tracers
```

## Public portfolio boundary

Use the [existing storefront](PUBLIC_PORTFOLIO.md) on a separate public origin so catalog, cart and checkout review share one implementation. Keep both original origins under Access. The guest renderer uses a service-only projection of the tagged catalog. Anonymous users can simulate completion without accounts, shipping or payments. Sharing the stack adds public load to the existing API and Redis, so stage and monitor limits before sharing.

## Portainer Deployment Strategy

Use the [Portainer release guide](PORTAINER_DEPLOYMENT.md) for the full test stack. Publish the four application images together and keep their digests and release receipt for rollback. Set application URLs and credentials at runtime so a domain change can reuse the same images.

- Keep the API private. The [automatic Stripe listener](PORTFOLIO_DEMO.md#stripe-test-listener) uses a dedicated sandbox and forwards events inside the stack.
- Use a trusted HTTPS proxy or an [optional Cloudflare Tunnel](PORTAINER_DEPLOYMENT.md#optional-cloudflare-tunnel) for the two web apps. Keep Access service credentials with the release operator.
- Treat the [image allowlist](PORTAINER_DEPLOYMENT.md#storefront-image-origins) as public. An empty or invalid list leaves bundled artwork available.

### Backend-only deployment

Use the [backend-only procedure](../README.md#backend-only-portainer-deployment) when hosting the clients and managing webhook delivery separately. This profile deploys a tagged API and worker pair with Redis. Its API binds to host loopback.

## Key Principles

1. **Clean Architecture**: Inward package dependencies with explicit application ports
2. **DRY**: Reuse shared contracts and workflows where they have a common responsibility
3. **Environment Agnostic**: Code doesn't change between envs
4. **KISS and Modularity**: Preserve focused modules and one routine release profile, with scale infrastructure as a separate reference
5. **Test Early**: Tests from day 1
6. **Security Progressive**: Add as we go (portfolio project)
7. **Documentation as Code**: Keep docs updated

## References

- [Architecture Overview](ARCHITECTURE.md)
- [Implementation Plan](IMPLEMENTATION_PLAN.md)
- [Commit Guide](COMMIT_GUIDE.md)
- [TypeScript Config Examples](TSCONFIG_EXAMPLES.md)

---

**Last updated** December 22, 2026

## Dependency security updates

CI retains the moderate-severity dependency audit gate. The lockfile records patched direct dependencies within their existing major versions, and root package overrides replace vulnerable transitive versions until their parents adopt the fixes. Overrides use version selectors where different supported major versions coexist, including brace-expansion.

The Infisical SDK still declares Zod 3 upstream. Its scoped Zod 4 override is covered by a real SDK authentication and secret-read test against a local fixture server. Glob and minimatch tool dependencies use patched newer majors, UUID 9 callers receive the CommonJS-compatible UUID 11 release, and the esbuild 0.28 override covers the tsup and tsx build paths. Verify API, client and Storybook builds, lint, types, tests, image optimization and container startup when changing these overrides. Revisit each override when upgrading its parent dependency so upstream-supported resolutions can replace it.
