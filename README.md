# EcomSaaS

A multi-tenant TypeScript e-commerce platform enabling vendors to create and manage online stores with Supabase authentication, Stripe payments, and shared domain and application layers.

[Watch the walkthrough](docs/media/commerce-demo.mp4) · [Vendor experience](#vendor-experience) · [Architecture](docs/ARCHITECTURE.md) · [Run the sample catalog](docs/PORTFOLIO_DEMO.md) · [Stage the public demo](docs/PUBLIC_PORTFOLIO.md) · [Stripe sandbox evidence](docs/M1_RELEASE_PROOF.md)

## Customer experience

A shopper can discover independent stores, search their products and return to a saved cart. The optional guest demo uses the same storefront and stops at a simulated receipt. It creates no orders or payments.

[![Three sample shops in the EcomSaaS marketplace](docs/media/marketplace.jpg)](docs/PORTFOLIO_DEMO.md)

## Vendor experience

**Manage a store.** After [setting up a shop](docs/PORTFOLIO_DEMO.md#check-vendor-onboarding), vendors publish products and manage prices, availability and stock. Here, Atlantic Roasters manages the six coffees that shoppers see in its storefront.

![Atlantic Roasters inventory with product photos, prices, availability and stock levels](docs/media/inventory.jpg)

**Fulfill an order.** The seller checks payment and quantities, packs the order and records a carrier and tracking number. This sample shipment is in transit. The seller can print a packing slip or mark it delivered.

![Sample paid order in transit with line items, delivery fee, packing note, tracking and the next delivery action](docs/media/fulfillment.jpg)

**Show a product.** Vendors can [preview, replace or remove a main photo](docs/PORTFOLIO_DEMO.md#manage-a-product-image) while editing a listing. The private storefront shows it on product cards, detail pages and new cart lines. The editor flags invalid prices before saving and keeps the draft after an error.

**Track stock.** In [Products](docs/PORTFOLIO_DEMO.md#manage-inventory), vendors can set the sellable quantity and low-stock threshold. Reserving the last unit switches the listing to **Out of Stock**. Cancelling an unpaid reservation restores the units. The editor asks for a reload if stock moved while a vendor was changing it.

A returning vendor goes straight to the dashboard. The editor saves only the fields that changed and asks the vendor to reload if another editor changed the same field. Hiding a store removes its products from shopper results while preserving the listings in the dashboard. A saved link to a hidden listing offers a way back to the marketplace. A temporary catalog failure offers a retry.

The vendor dashboard stays private. The screenshots and [walkthrough](docs/media/commerce-demo.mp4) use synthetic data and a simulated order API. In the [separate sandbox checkout](docs/M1_RELEASE_PROOF.md), the NestJS API verifies Stripe webhooks, records payment and updates inventory in PostgreSQL. The two Next.js clients read the same order as it moves through fulfillment.

> **Portfolio Project**: This project demonstrates modern full-stack development practices, clean architecture, monorepo organization, and integration of production technologies including TypeScript, NestJS, Next.js, Supabase, and Stripe.

> **🤖 AI-Assisted Development**: Generative AI tools were used to accelerate drafting and iteration, but architecture, implementation decisions, and final code quality remain developer-owned, reviewed, and tested.

> **Security scope** — The [commerce tests][m3-tests] use synthetic data to verify access controls and response handling. Production readiness and compliance require independent assessment for each deployment.

## 🧭 What This Project Demonstrates

- A production-oriented TypeScript monorepo spanning API, worker, storefront, vendor dashboard, and shared packages
- Clean Architecture boundaries with reusable domain, application, infrastructure, contracts, validation, and UI layers
- End-to-end commerce workflows including authentication, catalog management, checkout, Stripe payments, order handling, and vendor operations
- Practical platform concerns such as queue-backed background work, Redis integration, health checks, shared tooling, and progressive observability planning
- A roadmap that intentionally extends into AI-assisted operations, storefront tooling, analytics, and production readiness work

## 🏛️ Architecture At a Glance

This diagram shows the queue-enabled runtime used by the scale and Portainer profiles. The GCP demo uses Cloud Scheduler to invoke application use cases through authenticated API endpoints, with Redis and the persistent worker omitted. The GCP profiles require separate frontend hosting. The [Portainer test stack](docs/PORTAINER_DEPLOYMENT.md) can also host both Next.js clients. See the [deployment profiles and cost limits](infra/terraform/README.md#deployment-profiles-and-costs).

```mermaid
flowchart LR
	Vendor[Vendor App\nNext.js] --> Api[NestJS API]
	Storefront[Storefront App\nNext.js] --> Api
	Worker[Background Worker\nNode.js + BullMQ] --> Redis[Redis / BullMQ]
	Api --> Redis
	Api --> AppLayer[Application + Domain Packages]
	Worker --> AppLayer
	Api --> Supabase[Supabase]
	Api --> Stripe[Stripe]
```

## 📚 Documentation

- **[Architecture Overview](docs/ARCHITECTURE.md)** - System design, technology stack, and architectural decisions
- **[Implementation Plan](docs/IMPLEMENTATION_PLAN.md)** - Detailed phased development roadmap
- **[Technical Decisions](docs/DECISIONS.md)** - Quick reference for all key technical decisions
- **[Portainer test deployment](docs/PORTAINER_DEPLOYMENT.md)** - Runtime settings, optional Cloudflare Tunnel, upgrades and rollback
- **[Stripe Setup](docs/STRIPE_SETUP.md)** - Stripe integration, webhook setup, and local testing
- **[Commit Guide](docs/COMMIT_GUIDE.md)** - Commit message conventions and guidelines
- **[TypeScript Config Examples](docs/TSCONFIG_EXAMPLES.md)** - Package configuration patterns
- **[Security Policy](SECURITY.md)** - Vulnerability reporting and security practices

## ✨ Key Features

- **Multi-Tenant Stores**: Vendors manage stores accessible through `/stores/[slug]`; custom subdomain routing remains planned
- **Marketplace**: Central discovery platform for all vendor stores
- **Account access** — Customers shop and vendors manage stores with separate accounts. Both apps offer a way to switch accounts before entering shipping or store details.
- **Order recovery** — Sign back into the original account and open **My Orders → Review payment** to resume an eligible reservation, even on a different device. Review the items, total and shipping address before paying. You can [correct shipping](docs/STRIPE_SETUP.md#correct-shipping-on-an-unpaid-order) on an eligible unpaid order. If checkout flags an earlier purchase, choose **Review existing order** to check its status. After payment or cancellation, **Allow a new purchase** clears the old checkout link without placing an order. Without a matching browser receipt, the current cart stays unchanged. [Recovery instructions](docs/STRIPE_SETUP.md#interrupted-payments-and-upgrades) cover lost responses, earlier purchases and uncertain outcomes.
- **Multi-Vendor Cart**: Customers shop across stores, with a separate order and payment per store. Each buyer has a separate browser cart and can review guest items before moving them into an empty cart
- **Stripe Payments**: Payment processing with provider-neutral gateway abstraction
- **Clean Architecture**: Shared domain and application layers with ports & adapters
- **Security Hardening**: Auth guards, ownership verification, body size limits, config validation
- **Experimental Blockchain Scaffold**: Foundry scaffold and pluggable `PaymentGateway` port remain available for future crypto exploration

## 📋 What's Implemented

> See [docs/IMPLEMENTATION_PLAN.md](docs/IMPLEMENTATION_PLAN.md) for current delivery milestones and the detailed backlog. Implemented core slices below describe available code. Browser journey proof, live deployment verification, and production-readiness criteria remain separate deliverables.

### ✅ Implemented Core Slices

| Phase                         | Description                                         | Highlights                                                                                                                                                                                                                                             |
| ----------------------------- | --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **0 — Foundation**            | Shared packages, domain models, infrastructure      | DDD entities (Store, Product, Order, Subscription), value objects (Money, Address), domain regression tests, shared validation (Zod), infrastructure adapters (cache, queue, storage, logger), shared UI library (shadcn + Tailwind)                   |
| **1 — API Foundation**        | NestJS API with Supabase auth & database            | Supabase JWT auth, repository pattern, service-role Supabase access, stores slug endpoint, e2e test framework                                                                                                                                          |
| **2 — Core Backend**          | Full CRUD APIs for stores, products, users, vendors | Store management, product catalog, user/vendor management, search & filtering, S3 storage adapter, security hardening (CORS, Helmet, rate limiting)                                                                                                    |
| **3 — Frontend Auth**         | Supabase SSR auth for both frontends                | Login/register (vendor + storefront), session middleware, API client with token injection, shared UI components wired in                                                                                                                               |
| **4 — Vendor Dashboard**      | Full vendor management experience                   | 2-step onboarding wizard, dashboard with stats, product CRUD (create/edit/delete), store settings (general/contact/address), shared TagInput component                                                                                                 |
| **5 — Marketplace**           | Storefront discovery and shopping                   | Store listing & detail pages, product catalog with search, product detail, multi-vendor cart with Zustand                                                                                                                                              |
| **6 — Orders & Payments**     | Checkout flow with Stripe                           | Multi-step checkout (review → shipping → payment), Stripe PaymentIntent integration, order placement & confirmation via webhooks, order management API, atomic order persistence                                                                       |
| **7.0 — Package Audit**       | Dependency and build health                         | Audit all workspace packages, fix version mismatches, ensure clean builds                                                                                                                                                                              |
| **7.1 — Code Quality**        | Architecture guardrails and hardening               | OwnershipVerifier extraction, provider-neutral payment port, durable webhook idempotency, atomic stock reservation, shared `@ecomsaas/api-client`, onboarding API routing, security hardening, config hygiene                                          |
| **7.2 — Redis + BullMQ**      | Queue/cache adapters and local runtime              | RedisCache (ioredis) + BullMQQueue adapters, Docker Compose with Redis, Bull Board admin UI with Basic Auth, health check with Redis status, graceful in-memory fallback                                                                               |
| **7.3 — Email Notifications** | Email infrastructure & notifications                | EmailSender port, Resend + Console adapters, HTML templates (order confirmation, status update), shared API/worker job handlers, durable delivery claims and retries, EmailModule with graceful fallback. Order outbox wired, deployment proof pending |
| **7.4 — Background Worker**   | Worker process and scheduled job plumbing           | Standalone Node.js worker, BullMQ consumers, explicit `consumer`/`scheduler` runtime modes, graceful shutdown, Docker Compose service, and all three scheduled processors now run end-to-end through application-layer use cases                       |
| **Deployment and Recovery**   | Backend packaging, migration, and rollback tooling  | Actual container startup checks, separate automation/email queues, atomic placement and payment recovery, versioned notification leases, prior-schema upgrade tests, and documented supported rollback targets                                         |

### 🔜 Selected Next Priorities

The December 2026 rebaseline prioritizes completing and proving the commerce journey. The [implementation plan](docs/IMPLEMENTATION_PLAN.md) defines acceptance criteria and dependencies. Milestones replace the old week-based schedule; calendar estimates require current availability and measured progress.

| Milestone                                                | Outcome                                                                                                                                      |
| -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| **M1 — Release proof**                                   | [Test release verified](docs/M1_RELEASE_PROOF.md) with browser checkout, fulfillment and isolated recovery. Order email testing is deferred. |
| **M1.5 — Portfolio demo**                                | Complete. [Guest checkout](docs/PUBLIC_PORTFOLIO.md) verified. Buyer accounts, vendor tools and Stripe tests stay private.                   |
| **M2 — Resumable checkout**                              | Passed [private checkout acceptance](docs/STRIPE_SETUP.md#private-checkout-acceptance), including shipping edits, cancellation and recovery. |
| **M3 — Operational visibility and measured performance** | Passed [local demo acceptance](docs/COMMERCE_BENCHMARKS.md#local-demo-acceptance) and [isolated security checks][m3-tests].                  |
| **M4 — Commerce demo and bounded copilot**               | Active. Revenue comparisons and order progress are available. Seller readiness and the read-only copilot remain.                             |

[m3-tests]: docs/M3_SECURITY_VERIFICATION.md

Retain Supabase authentication, the modular API and worker, and the existing deployment profiles. Full storefront publishing, broad analytics/realtime expansion, AI write actions, and blockchain remain later backlog. Remaining worker cleanup is scoped to a demonstrated runtime need.

## 🚧 Current Limitations / Next Steps

- Actual API/worker image startup and database recovery paths have local regression coverage using synthetic external-service credentials. Live GCP IAM, DNS/TLS activation, deployed health, and capacity remain environment verification work.
- Checkout requires a secure origin and browser support for Web Locks. Buyers can [cancel eligible unpaid reservations](docs/STRIPE_SETUP.md#buyer-cancellation-and-support) from My Orders. See the [M2 evidence and limits](docs/STRIPE_SETUP.md#private-checkout-acceptance).
- [Order tracking and fulfillment](docs/PORTFOLIO_DEMO.md#check-order-progress-and-fulfillment) show buyers the current step and shipping details. Vendors can see when fulfillment is on hold and keep their tracking details after a rejected update.
- [Store Settings](docs/PORTFOLIO_DEMO.md#check-seller-address-visibility) lets sellers publish the full business address per store. By default, shoppers see only city, province and country. Buyer invoices always include the full address.
- The vendor dashboard shows all-time paid revenue by currency. Choose the last 7 or 30 days or enter an inclusive UTC date range to compare each currency with the preceding period of equal length. Presets include today. Each order counts on its first matching paid receipt. Cancelled and refunded orders, including partial refunds, are excluded. Product and order counts stay unfiltered.
- A [private checkout trace](docs/CHECKOUT_DIAGNOSTICS.md) linked a test payment, verified webhook, queue and simulated delivery. The worker can report aggregate payment, delivery and queue health in JSON or Prometheus format. The [standalone monitoring project](infra/monitoring/STACK.md) provisions a private dashboard and alert rules. Hosted collection and delivery remain separate operator tasks.
- Before upgrading a Redis-backed stack, check for legacy repeatable jobs and follow the [queue upgrade and rollback steps](docs/PORTAINER_DEPLOYMENT.md#queue-upgrade-and-rollback).
- The full Portainer test stack hosts both clients. GCP and backend-only deployments require separate client hosting. External services can incur charges. The scale profile has an idle cost floor and a single persistent worker.
- The platform is suitable for portfolio review and architectural discussion, but it is not yet represented as production-audited software.

## 🏗️ Architecture

This monorepo contains multiple applications and shared packages following clean architecture principles.

### Workspace Structure

```
ecomsaas/
├── backends/
│   ├── api/           # Main NestJS API
│   └── worker/        # Background scheduler and queue consumer
├── clients/
│   ├── storefront/    # Customer storefront and marketplace
│   └── vendor/        # Vendor dashboard
├── packages/
│   ├── api-client/    # Shared HTTP client factory
│   ├── application/   # Use cases and port interfaces
│   ├── contracts/     # DTOs and API protocol types
│   ├── domain/        # Core entities, value objects, enums
│   ├── infrastructure/# Shared infra adapters
│   ├── ui/            # Shared UI components and design tokens
│   └── validation/    # Shared Zod schemas
├── blockchain/
│   └── contracts/     # Solidity smart contracts
├── supabase/          # Local Supabase config and SQL migrations
├── tools/db/          # Pinned migration CLI for operators and CI
├── docs/              # Architecture, planning, and setup docs
├── scripts/           # Build and utility scripts
├── test/              # Shared test assets/helpers
└── infra/             # Docker, scripts, and Terraform reference deployments/modules
```

## 🚀 Getting Started

### Prerequisites

- **Node.js**: v24.10.0 (see `.nvmrc`)
- **pnpm**: 10.24.0+
- **Supabase CLI** comes with the database tooling workspace. Use `pnpm run supabase` from the repository root after installation.
- **Stripe CLI** _(optional)_: For testing webhooks locally — `brew install stripe/stripe-cli/stripe`
- **Foundry** _(optional)_: For smart contract development — [install guide](https://book.getfoundry.sh/getting-started/installation)
- **Docker** _(optional)_: For running Redis locally — [install guide](https://docs.docker.com/get-docker/)

### Installation

```bash
# Use the correct Node version
nvm use

# Install dependencies
pnpm install

# Install Foundry dependencies (only needed for smart contract work)
cd blockchain/contracts && forge install && cd ../..

# Build all packages
pnpm build
```

### Local Infrastructure (Optional)

The development stack starts Redis on `127.0.0.1:6379` and a standalone worker. Generate a fresh local password for this shell or load a saved value from your private environment. Keep the same 64 lowercase hex characters for both services.

```bash
export REDIS_PASSWORD="$(openssl rand -hex 32)"
docker compose up -d
```

For host processes that use this Redis, put the same `REDIS_PASSWORD`, `REDIS_HOST=127.0.0.1` and `REDIS_PORT=6379` in the relevant backend's ignored `.env.local`. Remove any old `REDIS_URL` because it takes precedence. Avoid starting a second worker on the same queues. Keep development and deployment passwords separate.

**Portainer test deployment** packages both web apps, API, worker, Redis and an automatic Stripe test listener in one stack. Set application origins and credentials at runtime. An [optional Cloudflare Tunnel](docs/PORTAINER_DEPLOYMENT.md#optional-cloudflare-tunnel) connects the two web applications. Follow the [first release and rollback guide](docs/PORTAINER_DEPLOYMENT.md). Run `./scripts/ops/release-portainer.sh plan` for an offline preview.

Bundled catalog images work by default. For external products, configure [approved public image origins](docs/PORTAINER_DEPLOYMENT.md#storefront-image-origins) in `STOREFRONT_IMAGE_ORIGINS` at runtime. [Vendor uploads](docs/PORTAINER_DEPLOYMENT.md#product-image-storage) also require S3-compatible storage. The public guest catalog keeps its bundled artwork.

### Backend-only Portainer deployment

Use [the backend-only template](docker-compose.ecomsaas.local.yml) when hosting both web apps separately. It runs the API, worker and authenticated Redis. Configure webhook delivery separately.

1. From the reviewed checkout, run `scripts/ops/build-ecomsaas-images.sh`. The script checks both images before pushing to `REGISTRY`. Use the pair tag printed after both pushes succeed.
2. Set `REGISTRY`, `ECOMSAAS_IMAGE_TAG`, backend credentials and `STRIPE_WEBHOOK_SECRET` using [the environment example](portainer.env.example). Set `CORS_ORIGIN` to the client origins when they differ from the local defaults. The Docker host must reach the registry.
3. For Portainer Git or upload deployments, enter the settings in the stack UI. For Compose CLI, use a private `portainer.env` and run `docker compose --env-file portainer.env -f docker-compose.ecomsaas.local.yml up -d`.

The backend-only API listens on host loopback at `API_HOST_PORT` (default `3000`). Before updating an older backend-only stack, move any direct network clients to an authenticated proxy that can reach that loopback port. The backend `.env.prod.example` files describe standalone services. Compose reads the explicitly mapped stack variables.

### Environment Setup

For local development, copy each `.env.example` and fill in your values. The [Portainer test stack](docs/PORTAINER_DEPLOYMENT.md#first-stack-creation) reads its settings at runtime from stack variables.

```bash
# API server
cp backends/api/.env.example backends/api/.env

# Storefront client
cp clients/storefront/.env.example clients/storefront/.env.local

# Vendor dashboard (optional — only if working on vendor features)
cp clients/vendor/.env.example clients/vendor/.env.local
```

**Where to get the values:**

| Variable                                                         | Source                                                                                                |
| ---------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` | Supabase project → Settings → API                                                                     |
| `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`      | Same as above (public-safe keys)                                                                      |
| `STRIPE_SECRET_KEY`                                              | [Stripe Dashboard → API keys](https://dashboard.stripe.com/test/apikeys) — Secret key (`sk_test_...`) |
| `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY`                             | Same page — Publishable key (`pk_test_...`)                                                           |
| `STRIPE_WEBHOOK_SECRET`                                          | Output of `stripe listen` CLI command (`whsec_...`)                                                   |

Configure [session verification and email redirects](docs/SUPABASE_AUTH.md) for both web origins before testing signup.

### Database Setup

Run `pnpm run supabase --version` from the root to verify the CLI pinned in
[tools/db/package.json](tools/db/package.json). This command selects the workspace
binary even if a different version is installed globally. The backend image
checks reject the CLI and its native packages. Older CLI versions can
[misread SQL identifiers containing `atomic`](https://github.com/supabase/cli/issues/5020)
and fail with SQLSTATE 42601. Run `pnpm test:db-cli` from the root to rehearse a
clean installation, TLS verification, upgrade and repeat push using disposable
local PostgreSQL 17 and PostgREST 14.3 containers. The test also submits two
competing store edits over HTTP and checks that the second returns a conflict
without overwriting the first. Use a clean checkout of the migration files,
Bash, Python 3.10+, OpenSSL with `-addext` support and local Docker.

#### Upgrade an existing project

Use a clean checkout of the reviewed commit on a trusted operator machine. The
[preflight](scripts/ops/migration_preflight.py) and [separate upgrade command](scripts/ops/apply_migrations.py)
use the workspace CLI with an explicit database connection. Neither needs a
CLI login, macOS Keychain approval or an API access token. Keep these settings
out of Git, application environments, build arguments and stack settings.

1. Set `EXPECTED_SUPABASE_PROJECT_REF` privately from the intended dashboard.
   Verify that `supabase/.temp/project-ref` contains the same identifier.
   You can create this ignored file independently of CLI login.
2. Supply **one** database password source. Prefer `SUPABASE_DB_PASSWORD_FILE` set to
   an absolute path outside the checkout, owned by you, mode `0400` or `0600`,
   with a single UTF-8 line and no symlink. Alternatively, have a secret manager
   inject `SUPABASE_DB_PASSWORD` for the Python command only. The file option
   also keeps the password out of the operator process environment. Missing or
   ambiguous credentials stop the check. Never put a password in a URL or argument.
3. The default is the project's direct connection. For IPv4, verify
   `supabase/.temp/pooler-url` against the dashboard's [shared session pooler](https://supabase.com/docs/guides/database/connecting-to-postgres).
   Use the password-free PostgreSQL URI for the project's `postgres` user on
   port 5432, database `postgres`, without query parameters. An invalid pooler
   file blocks the command. Both routes verify the server name and certificate.
   If required, set `SUPABASE_DB_CA_FILE` to the absolute path of the trusted
   database CA certificate downloaded from the project.

Each database command receives a temporary `PGPASSFILE` scoped to the exact host,
port, database and account. The file has mode `0600` and is removed when the
command exits. The CLI receives no password in its arguments or environment.

Run the read-only check. It verifies the project, CLI pin, recorded history
and proposed SQL filenames. Each CLI command has a 45-second deadline. Reports
show only migration versions and counts.

```bash
python3 -B scripts/ops/migration_preflight.py
```

Stop on any discrepancy or timeout. Verify access, the schema and an independent
history export before retrying. Never switch to a global CLI, repair history or
replay earlier SQL to clear this check. For an independently verified shorter
history, set `REVIEWED_FIRST_MIGRATION` to the first recorded version for both
commands during this release only. Each stages a temporary copy from that version onward and
requires a contiguous match. It cannot prove the contents of already applied SQL.

If versions are pending, review the SQL and follow the
[backup and upgrade procedure](infra/terraform/README.md#backend-upgrade-and-rollback).
Keep a single operator in charge of schema changes. Only after backup and
approval, use the same commit and settings and supply **all** approved 14-digit
versions in order, separated by spaces. Skip this step if none are pending.

```text
python3 -B scripts/ops/apply_migrations.py --approved <version> [<version> ...]
```

The upgrade repeats preflight and requires the exact approved list. Each push
gets only the next approved SQL file. Earlier filenames contain a statement
that stops execution if the CLI attempts a replay. Later files are absent.
After each push the operator tool verifies the applied filename, history and
remaining plan. It never retries a write automatically.

**Earlier steps can remain committed if a later step fails.** Stop on any
discrepancy. Reconcile history and schema privately, run a fresh preflight
and approve only the remaining versions before continuing. Clear temporary
release settings when finished.

#### Bootstrap a new empty project

The existing-project guard requires a recorded baseline. Only for an independently
confirmed **empty** project, use the linked CLI with its own login and check the
full dry run. These manual bootstrap commands may prompt for credentials.

```bash
pnpm run supabase db push --linked --dry-run --skip-vault
# Only after review, backup and approval
pnpm run supabase db push --linked --skip-vault
```

#### Backend compatibility

Apply all pending migrations through [commerce readiness](supabase/migrations/20261229000002_commerce_readiness.sql). Start the matching API and worker before the clients, then reload any open settings tabs. The [store edit migration](supabase/migrations/20261229000001_store_settings.sql) lets two tabs save different fields and rejects conflicting edits to the same field.

The API and worker check `backend_ready_20261229()` on startup. The probe checks the previous backend contract and the function, table and column permissions needed for store edits, product visibility, buyer invoices and vendor revenue. Keep earlier probes for image rollback. [Portainer deployment](docs/PORTAINER_DEPLOYMENT.md#verify-and-update) checks the new probe before updating the stack.

Earlier storefronts rely on direct store reads for invoices, and earlier APIs always return the full address. [Check seller address visibility](docs/PORTFOLIO_DEMO.md#check-seller-address-visibility) before accepting orders.

The [private operations check](docs/OPERATIONS.md) uses a separate service-only aggregate function. Payments with
a mismatched capture stay in review, and stale cleanup requires a record of the
stock actually deducted. For a new cloud demo, follow the
[first deployment guide](./infra/terraform/README.md#first-demo-deployment).

Check [order email holds and recovery](docs/PORTAINER_DEPLOYMENT.md#order-email-holds) before resuming delivery.
Reconcile missing or unreadable provider receipts before replaying a message.
The notification upgrade preserves the original boolean RPC for running older
clients and introduces `claim_notification_delivery_v2` for fenced consumers.
Environments that applied the earlier JSON-returning version require a drained
consumer rollout. Rollback targets must use the original boolean or versioned-v2
notification contract. Earlier unversioned JSON-client images require a patched
image. Follow the [upgrade and rollback procedure](./infra/terraform/README.md#backend-upgrade-and-rollback).

### Running Services

```bash
# Start everything (API + storefront + vendor dashboard)
pnpm dev
```

Or run services individually:

```bash
pnpm --filter @ecomsaas/api dev        # API        → http://localhost:3000
pnpm --filter @ecomsaas/storefront dev # Storefront → http://localhost:3001
pnpm --filter @ecomsaas/vendor dev     # Vendor     → http://localhost:3002
```

### Stripe Webhooks (Local Dev)

The Portainer test stack starts its [Compose listener](docs/PORTFOLIO_DEMO.md#stripe-test-listener). For local development without that listener, run in a separate terminal.

```bash
stripe listen --forward-to localhost:3000/api/v1/webhooks/stripe
```

Copy the `whsec_...` secret it prints into `backends/api/.env` as `STRIPE_WEBHOOK_SECRET`.

### Verify Everything Works

```bash
# Health check
curl http://localhost:3000/health

# Run all checks
pnpm type-check && pnpm lint && pnpm test
```

Keep [health probes](docs/PORTAINER_DEPLOYMENT.md#health-diagnostics) below 30
requests per minute per client IP per API instance. Inspect the JSON checks
even on HTTP 200.

## 📦 Development

### Common Commands

```bash
# Run all apps in development mode
pnpm dev

# Build all packages and apps
pnpm build

# Lint all code
pnpm lint

# Fix linting issues
pnpm lint:fix

# Format code with Prettier
pnpm format

# Check formatting
pnpm format:check

# Run workspace tests
pnpm test

# Optional local service benchmark with synthetic data, outside CI
pnpm --filter @ecomsaas/api... build
pnpm --silent bench:commerce

# Run the vendor browser tests after pnpm build (requires Google Chrome)
node --test test/browser/*.test.mjs
```

### Working with Workspaces

```bash
# Add a dependency to a specific workspace
pnpm --filter @ecomsaas/api add stripe

# Run a command in a specific workspace
pnpm --filter @ecomsaas/storefront dev

# Add a dev dependency to the root
pnpm add -D -w <package-name>
```

## 🔧 Technology Stack

- **Build System**: Turborepo for monorepo task orchestration
- **Package Manager**: pnpm with workspaces
- **Language**: TypeScript (with per-package configuration strategy)
- **Code Quality**: ESLint, Prettier, Husky, lint-staged
- **Commits**: Conventional Commits with commitlint

### TypeScript Strategy

The root `tsconfig.json` provides minimal base settings. Each package extends it and overrides for its needs:

- **Shared packages**: `module: "ESNext"`, `moduleResolution: "bundler"` (ESM-only)
- **Backend services**: Same ESM config with NestJS SWC compiler
- **Web applications**: `module: "ESNext"`, `moduleResolution: "bundler"` with Next.js
- **All packages**: Built with tsup (ESM output, DTS generation, sourcemaps)

See [docs/TSCONFIG_EXAMPLES.md](docs/TSCONFIG_EXAMPLES.md) for detailed examples.

## 📝 Contributing

### Commit Convention

This project uses [Conventional Commits](https://www.conventionalcommits.org/) with **required scopes**:

```bash
feat(api): add new payment gateway
fix(web): resolve checkout cart issue
docs(readme): update API documentation
chore(deps): upgrade dependencies
```

**Scopes are required** to help organize changes in this monorepo. See the complete guide: [docs/COMMIT_GUIDE.md](docs/COMMIT_GUIDE.md)

### Git Hooks

- **pre-commit**: Runs lint-staged (ESLint + Prettier on staged files)
- **commit-msg**: Validates commit messages follow conventional commits with scopes

## 📄 License

ISC License - This project is open source for learning and portfolio purposes.

The ISC license allows anyone to use, modify, and distribute this code freely, including for commercial purposes, with minimal restrictions. As the original author, I retain the right to use this codebase for any purpose, including private commercial ventures.

See the LICENSE file for full details.
