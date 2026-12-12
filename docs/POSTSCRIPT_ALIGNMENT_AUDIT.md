# Postscript Senior Backend Alignment Audit

Date: 2026-06-05

> **Historical snapshot, retained December 4, 2026.** This document records the June audit, including its scores, findings, test counts, and effort estimates. Use [the current implementation plan](IMPLEMENTATION_PLAN.md) for project status and delivery priorities, and [the deployment runbook](../infra/terraform/README.md#backend-upgrade-and-rollback) for current recovery procedures. December work added payment-recovery and notification-compatibility implementations, PostgreSQL upgrade/rollback regression coverage, and actual API/worker image startup checks. Revalidate individual June findings against current code before creating tasks from them. Live cloud proof, capacity measurements, and broader operational visibility remain outstanding.

This audit reviewed the June 5 repository snapshot against the backend/platform expectations in the reference role. It credited only what was visible in code, tests, Docker/Terraform/CI config, and documentation at that time. The body below is preserved as historical evidence.

## Executive Summary

- Current alignment score: `6.5 / 10`
- Strongest current evidence:
  - TypeScript backend architecture with meaningful package boundaries
  - Ecommerce domain modeling with atomic order persistence and stock reservation
  - Real worker-side automation flows for reconciliation, stale-order cleanup, and low-stock alerts
  - Credible GCP deployment/IaC reference path with GitHub OIDC, Cloud Run, Cloud Scheduler, and scale-stack Terraform
- Largest gaps:
  - payment/webhook reliability is implemented but not strongly proven by tests or payment-row idempotency
  - runtime observability is still thin at the application layer
  - autoscaling/orchestration evidence stops at Cloud Run config; there is no Kubernetes proof and no validated probe/scaling story
  - public docs contain several stale or stronger-than-code claims

## Audit Method

Inspected:

- Repo guidance and architecture docs:
  - `docs/AGENT_GUIDE.md`
  - `README.md`
  - `docs/ARCHITECTURE.md`
  - `docs/IMPLEMENTATION_PLAN.md`
  - `docs/DECISIONS.md`
  - `infra/README.md`
  - `infra/terraform/README.md`
- Backend and shared code:
  - `backends/api/src/**`
  - `backends/worker/src/**`
  - `packages/application/src/**`
  - `packages/infrastructure/src/**`
  - `supabase/migrations/**`
- Delivery/runtime config:
  - `docker-compose.yml`
  - `backends/api/Dockerfile`
  - `backends/worker/Dockerfile`
  - `.github/workflows/*.yml`
  - `infra/terraform/**`

Validation run:

- Passed:
  - `pnpm --filter @ecomsaas/application test` → `39` tests
  - `pnpm --filter @ecomsaas/worker test` → `32` tests
  - `pnpm --filter @ecomsaas/api test` → `108` tests
- Not fully verified:
  - `pnpm --filter @ecomsaas/api test:e2e` failed in this sandbox due restricted local networking and server bind permissions, and the suite itself uses mocked Supabase rather than a real database-backed environment (`backends/api/test/helpers/create-test-app.ts`).

## A. Repository Map Against Reference Requirements

| Requirement                                                            | Existing evidence in repo                                                                                                                                                      | Exact files or directories                                                                                                                                                                                                                                                                                                            | Confidence  | Gap                                                                                                                                                         | Recommended action                                                                                         |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Build and evolve distributed backend systems with TypeScript           | TypeScript monorepo with a NestJS API, standalone worker, shared domain/application/infrastructure packages, and shared ports/adapters                                         | `backends/api/`, `backends/worker/`, `packages/domain/`, `packages/application/`, `packages/infrastructure/`                                                                                                                                                                                                                          | `confirmed` | The strongest distributed-systems proof is in code structure, not in runtime validation under failure/load                                                  | Add one focused reliability test around webhook replay or stock-reservation concurrency                    |
| Architect scalable REST APIs for internal and external use             | Public REST controllers for stores/products/orders/users/vendors/checkout plus internal automation endpoints; pagination/filtering; auth and throttling; Cloud Run deploy path | `backends/api/src/*/*.controller.ts`, `backends/api/src/internal-jobs/internal-jobs.controller.ts`, `backends/api/src/app.module.ts`, `infra/terraform/modules/cloud_run_service/main.tf`                                                                                                                                             | `partial`   | No load/perf evidence, thin request-level observability, and no proof of deploy-time health gating                                                          | Add structured request logging, correlation IDs, and one focused throughput/failure-mode test              |
| Drive decoupling and modularization into flexible components           | Clean Architecture boundaries are real, with application ports, infrastructure adapters, and separate API/worker composition roots                                             | `packages/application/src/ports/**`, `packages/application/src/use-cases/**`, `packages/infrastructure/src/**`, `backends/api/src/*/*.module.ts`, `backends/worker/src/main.ts`                                                                                                                                                       | `confirmed` | Docs still blur the current demo-vs-scale automation path and contain stale structure claims                                                                | Add a short ADR documenting the dual automation execution modes and update architecture docs               |
| Use autoscaling strategies on Kubernetes or another container platform | Cloud Run min/max scaling is defined for demo and scale stacks; scheduler-driven demo path avoids always-on worker cost                                                        | `infra/terraform/gcp/deployments/main.tf`, `infra/terraform/gcp-scale/deployments/main.tf`, `infra/terraform/modules/cloud_run_service/main.tf`                                                                                                                                                                                       | `partial`   | No Kubernetes manifests, no HPA/probe proof, no validated autoscaling behavior, and worker scale path is a single VM                                        | Do not add Kubernetes yet; harden and document the Cloud Run path first                                    |
| Improve resilience and remove single points of failure                 | Atomic order RPC, optimistic concurrency, batched stock reservation, durable webhook-event log, BullMQ retries/backoff, graceful shutdown, Redis fallback                      | `supabase/migrations/20260408200001_atomic_order_save.sql`, `supabase/migrations/20260413000001_optimistic_concurrency.sql`, `supabase/migrations/20260413000002_reserve_stock_batch.sql`, `supabase/migrations/20260413000000_webhook_events.sql`, `packages/infrastructure/src/queue/BullMQQueue.ts`, `backends/worker/src/main.ts` | `partial`   | Payment rows are not idempotent by provider event; low-stock alert delivery is not durably deduplicated across instances; scale worker is still a single VM | Make payment recording idempotent and add durable low-stock alert dedup/preferences                        |
| Work with relational and NoSQL databases and thoughtful data modeling  | Strong PostgreSQL/Supabase schema and migrations; Redis used for queue/cache; order/payment state modeled explicitly                                                           | `supabase/migrations/**`, `backends/api/src/orders/repositories/supabase-order.repository.ts`, `packages/infrastructure/src/cache/RedisCache.ts`, `packages/infrastructure/src/queue/BullMQQueue.ts`                                                                                                                                  | `partial`   | No document/NoSQL store beyond Redis; a few operational indexes/constraints are still missing                                                               | Add payment-event uniqueness and a DB-backed concurrency test; claim Redis exposure, not broad NoSQL depth |
| Build and observe applications on AWS; Datadog ideal but not mandatory | GCP demo and scale Terraform is real; Cloudflare/GitHub OIDC/Cloud Run/Cloud Scheduler/Redis/Memorystore references exist; S3 adapter provides AWS SDK exposure                | `infra/terraform/**`, `.github/workflows/deploy.yml`, `packages/infrastructure/src/storage/S3Storage.ts`                                                                                                                                                                                                                              | `partial`   | No AWS deployment/IaC, no Datadog, and runtime app observability is weaker than infra scaffolding suggests                                                  | Claim GCP cloud deployment, not AWS; improve app-layer observability before broad observability claims     |
| Use AI-first engineering tools without sacrificing quality             | Repo has explicit AI-agent governance and public documentation of AI-assisted development                                                                                      | `AGENTS.md`, `docs/AGENT_GUIDE.md`, `.github/copilot-instructions.md`, `README.md`                                                                                                                                                                                                                                                    | `confirmed` | Public proof is process-oriented, not runtime/product-oriented                                                                                              | Keep the claim about AI-assisted engineering workflow narrow and honest                                    |
| Balance 0-to-1 development with improvement of existing systems        | Repository shows greenfield package creation plus later hardening migrations, worker additions, and infra evolution                                                            | `docs/IMPLEMENTATION_PLAN.md`, `supabase/migrations/**`, `infra/terraform/**`, `backends/worker/**`                                                                                                                                                                                                                                   | `confirmed` | Public docs do not always separate “implemented” from “reference” cleanly                                                                                   | Tighten README and architecture docs to distinguish shipped slices from reference scaffolding              |
| Communicate technical tradeoffs clearly                                | There is real tradeoff documentation for queueing, deployment modes, cost, and identity boundaries                                                                             | `docs/DECISIONS.md`, `infra/README.md`, `infra/terraform/README.md`                                                                                                                                                                                                                                                                   | `partial`   | Several docs now contradict the code or one another                                                                                                         | Prune stale decisions and convert the important ones into short ADRs/runbooks                              |
| Ecommerce workflows                                                    | Checkout, order placement, webhook confirmation, payment reconciliation, stale-order cleanup, and low-stock alert flows are implemented                                        | `backends/api/src/checkout/**`, `packages/application/src/use-cases/orders/**`, `packages/application/src/use-cases/products/ProcessLowStockAlerts.ts`, `packages/infrastructure/src/automation/**`                                                                                                                                   | `confirmed` | Stripe Connect is still deferred; replay/reliability proof is weak; some operational preferences are missing                                                | Harden webhook/payment idempotency and finish alert preferences/dedup                                      |
| Testing strategy and CI/CD                                             | 67 test files across domain/application/infrastructure/API/worker; CI runs build/lint/type-check/tests/e2e; deploy and infra-lint workflows exist                              | `backends/api/test/**`, `packages/**/**/*.test.ts`, `.github/workflows/ci.yml`, `.github/workflows/deploy.yml`, `.github/workflows/infra-lint.yml`, `.github/workflows/infracost.yml`                                                                                                                                                 | `partial`   | “e2e” tests are mocked HTTP-level tests, not real infra-backed; checkout/webhook reliability lacks dedicated tests; e2e setup is environment-sensitive      | Add one DB-backed reliability test and relabel/document the current mocked HTTP tests more accurately      |

## Documentation Claims That Are Inaccurate, Stale, or Stronger Than the Code

| Claim                                                                               | Current source                                                      | What the code actually supports                                                                                                          | Severity |
| ----------------------------------------------------------------------------------- | ------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| `infra/` is reserved / empty                                                        | `README.md`, `docs/ARCHITECTURE.md`                                 | `infra/terraform/**`, `infra/docker/**`, and `infra/scripts/**` are now substantial and active                                           | High     |
| `infra/terraform/` is planned / not yet created                                     | `docs/ARCHITECTURE.md`                                              | Terraform is present for `gcp/`, `gcp-scale/`, and shared modules                                                                        | High     |
| Stripe Connect / multi-vendor payment splitting is an active implemented capability | `docs/ARCHITECTURE.md`, `docs/DECISIONS.md`, `docs/STRIPE_SETUP.md` | `StripePaymentGateway` creates plain PaymentIntents; `CheckoutService` explicitly says platform-level splitting can be added later       | High     |
| Request-scoped JWT propagation into Supabase client context is complete             | `docs/IMPLEMENTATION_PLAN.md`                                       | `DatabaseModule` comment says request-scoped auth token propagation still needs to be added; repositories mainly use service-role client | High     |
| Current auth baseline is remote token validation via `auth.getUser(token)`          | `docs/IMPLEMENTATION_PLAN.md`                                       | `SupabaseAuthGuard` does local JWT verification with `jose` and `SUPABASE_JWT_SECRET`                                                    | Medium   |
| Current auth baseline uses Supabase JWKS                                            | `docs/DECISIONS.md`                                                 | `SupabaseAuthGuard` uses the shared JWT secret, not JWKS                                                                                 | Medium   |
| Worker business logic for reconciliation/alerts/cleanup is still pending            | `docs/DECISIONS.md`                                                 | The three use cases and worker-side adapters are implemented and tested                                                                  | Medium   |
| Observability can be claimed as implemented via tracing abstraction                 | `packages/infrastructure/README.md`, implied by docs                | Tracing exists only as noop/console abstractions; `otel` throws “not yet implemented”                                                    | Medium   |

## B. The 5 Highest-Value Improvements

Ranking logic:

- highest weight: backend/platform relevance and honest proof of experience
- second weight: small implementation surface with strong tests/docs
- penalty: anything that creates “microservice theatre” or fake production claims

### 1. Make payment event recording idempotent and prove webhook replay behavior

- Why it matters:
  - This is the cleanest backend/ecommerce reliability win in the repo.
  - Webhook idempotency is already partly implemented through `webhook_events`, but `payments` rows can still duplicate on replay/crash timing because inserts are not constrained by `provider_event_id`.
  - It converts “I know webhook reliability concepts” into concrete evidence.
- Specific files likely to change:
  - `supabase/migrations/` with a new payments-uniqueness migration
  - `backends/api/src/checkout/supabase-payment.repository.ts`
  - `backends/api/src/checkout/checkout.service.ts`
  - new tests under `backends/api/src/checkout/`
- Estimated effort: `under 4 hours` to `1 day`
- Acceptance criteria:
  - A unique constraint or partial unique index prevents duplicate payment rows for the same provider event.
  - Payment recording treats duplicate provider events as idempotent success.
  - Duplicate webhook replay no longer creates duplicate payment records.
  - The reliability behavior is documented in a short runbook or README note.
- Tests or verification:
  - Unit/integration tests for duplicate webhook deliveries and already-confirmed orders.
  - Optional manual verification with Stripe CLI replay notes.
- What the completed work would honestly demonstrate:
  - Thoughtful payment/webhook reliability
  - Data-integrity-minded migration design
  - Practical idempotency under failure/retry conditions

### 2. Add a minimal, credible observability foundation at the application layer

- Why it matters:
  - The repo already has cloud alerting scaffolding, but the app/worker runtime story is still thin.
  - `RequestLoggerMiddleware` exists but is not wired, and the health surface does not expose queue/backend mode or correlation-friendly runtime context.
  - This is high-signal platform evidence without pretending to have full production APM.
- Specific files likely to change:
  - `backends/api/src/common/middleware/request-logger.middleware.ts`
  - `backends/api/src/app.module.ts` or bootstrap wiring
  - `backends/api/src/health/health.controller.ts`
  - `backends/worker/src/main.ts`
  - docs in `README.md` or a new runbook
- Estimated effort: `under 4 hours` to `1 day`
- Acceptance criteria:
  - HTTP request logging is actually enabled.
  - API logs and worker logs include stable correlation fields such as request ID or job ID.
  - `/health` clearly reports dependency status and whether Redis/BullMQ is active or degraded.
  - The README describes this as local/runtime observability foundation, not production observability.
- Tests or verification:
  - Middleware/controller specs
  - `curl /health`
  - Example log output captured in docs
- What the completed work would honestly demonstrate:
  - Operational awareness
  - Practical instrumentation judgment
  - The ability to improve observability without vendor-heavy overreach

### 3. Finish low-stock alert hardening with durable deduplication and vendor preferences

- Why it matters:
  - This is the most credible “finish a real worker workflow” improvement.
  - The workflow already exists end-to-end, but it lacks durable cross-instance dedup and vendor-specific operational preferences.
  - It demonstrates worker reliability, background-job design, and user-facing operational controls.
- Specific files likely to change:
  - `packages/application/src/use-cases/products/ProcessLowStockAlerts.ts`
  - `packages/application/src/ports/LowStockAlertSource.ts`
  - `packages/infrastructure/src/automation/SupabaseLowStockAlertSource.ts`
  - `backends/api/src/users/**`
  - `supabase/migrations/**`
- Estimated effort: `1 day` to `2–3 days`
- Acceptance criteria:
  - Vendors can opt in/out of operational alert email delivery.
  - The same store/alert window cannot send duplicate low-stock emails across retries or multiple instances.
  - The dedup state has a clear persistence model and cleanup strategy.
- Tests or verification:
  - Application-layer use-case tests
  - Supabase adapter tests
  - Manual end-to-end smoke path using a seeded low-stock product
- What the completed work would honestly demonstrate:
  - Worker resilience beyond happy-path processing
  - Durable background workflow design
  - Sensible operational product thinking

### 4. Add one real database-backed reliability test for concurrency or transactional integrity

- Why it matters:
  - Current “e2e” coverage is HTTP-level with mocked Supabase; it does not prove the SQL/RPC integrity work under real concurrency.
  - A single high-value DB-backed test would carry more portfolio weight than many more mocked controller tests.
- Specific files likely to change:
  - new integration test harness under `backends/api/test/` or `supabase/`
  - maybe `package.json` scripts and test docs
  - possibly small test helpers around Supabase local or Postgres
- Estimated effort: `1 day` to `2–3 days`
- Acceptance criteria:
  - At least one test runs against a real database and proves one of:
    - atomic stock reservation prevents oversell
    - stale-order cleanup cancels and restores inventory transactionally
    - duplicate webhook replay is idempotent at the persistence layer
  - The test can be run locally with clear prerequisites.
- Tests or verification:
  - dedicated integration test command
  - local DB/Supabase validation instructions
- What the completed work would honestly demonstrate:
  - Stronger backend judgment than mocked controller coverage alone
  - Confidence in transactional behavior
  - Respect for failure-mode testing

### 5. Harden the Cloud Run reference deployment rather than adding Kubernetes

- Why it matters:
  - The repo already has a more credible cloud story in Terraform than it does a Kubernetes story.
  - The fastest honest platform win is to strengthen the Cloud Run path with health-oriented deployment checks and better worker/image CI coverage.
- Specific files likely to change:
  - `infra/terraform/modules/cloud_run_service/main.tf`
  - `infra/terraform/gcp/deployments/main.tf`
  - `infra/terraform/gcp-scale/deployments/main.tf`
  - `.github/workflows/deploy.yml`
  - `infra/terraform/README.md`
- Estimated effort: `1 day`
- Acceptance criteria:
  - The Cloud Run module supports explicit health-oriented startup/liveness behavior or a documented smoke-check step.
  - The deploy docs show how to verify `/health` and internal jobs post-deploy.
  - Worker image build/validation is clearly accounted for in the scale path.
- Tests or verification:
  - `terraform validate`
  - deployment workflow dry-run reasoning/docs
  - post-deploy smoke checklist
- What the completed work would honestly demonstrate:
  - Real cloud deployment readiness on the platform actually used in the repo
  - Better operational discipline than a keyword-only Kubernetes add-on

## C. Candidate Areas: Accept, Reject, or Reframe

### 1. Worker resilience

Current state:

- `BullMQQueue` has retry/backoff defaults (`attempts: 3`, exponential backoff) in `packages/infrastructure/src/queue/BullMQQueue.ts`.
- Worker shutdown is handled cleanly in `backends/worker/src/main.ts`.
- Payment reconciliation and stale-order cleanup both treat optimistic concurrency conflicts as safe skips.
- Low-stock alerts have no durable cross-instance deduplication; the only explicit dedup in the repo today is the API email module’s per-process `processedKeys` set in `backends/api/src/email/email.module.ts`.

Judgment:

- Do not spend time “finishing one real workflow.” That work is already done for three workflows.
- The highest-value worker improvement is to harden an existing workflow:
  - durable low-stock alert deduplication
  - vendor notification preferences
  - payment-record idempotency around webhook replay

### 2. Observability

Current state:

- API health check covers only database and Redis status: `backends/api/src/health/health.controller.ts`
- Global exception filter logs 5xx errors: `backends/api/src/common/filters/global-exception.filter.ts`
- Worker logging is better than API logging because it already uses structured child loggers: `backends/worker/src/processors.ts`
- `RequestLoggerMiddleware` exists but is not wired anywhere: `backends/api/src/common/middleware/request-logger.middleware.ts`
- Tracing abstraction exists, but only `noop` and `console` are implemented; `otel` throws: `packages/infrastructure/src/tracing/Tracer.ts`
- Terraform observability is stronger than app instrumentation: `infra/terraform/modules/observability/main.tf`

Recommendation:

- Build a minimal app-layer observability foundation first:
  - enable request logging
  - add request/job correlation IDs
  - expose queue/backend mode and dependency health
  - document how to validate it locally and in the demo cloud path

OpenTelemetry vs New Relic tradeoff:

- `OpenTelemetry` is only worth adding if you will actually export traces to Cloud Trace/OTLP and show the output. Local-only “we added spans” work is low proof value.
- `New Relic` is explicitly planned in docs, but adding it now would introduce a vendor dependency before the repo has basic request/job instrumentation.
- Best near-term choice: no vendor APM yet; ship structured logging plus health/correlation first, then choose OTel or New Relic when a real export/dashboards path exists.

### 3. Autoscaling and orchestration

Current state:

- There is real Cloud Run scaling config in Terraform.
- There are no Kubernetes manifests, Helm charts, HPAs, or local kind/k3d/minikube validation assets anywhere in the repo.
- The scale path still uses a single worker VM rather than container-orchestrated worker replicas.

Judgment:

- A small Kubernetes reference deployment is not the best next move.
- It would read as keyword matching unless you also add:
  - health probes
  - resource requests/limits
  - local validation instructions
  - a clear explanation of why Kubernetes is preferable to the current Cloud Run/VM split

Recommendation:

- Reject near-term Kubernetes work.
- Prefer Cloud Run reference hardening and validation.
- If you want orchestration evidence later, do it after the Cloud Run path is tighter and only as a locally validated reference deployment.

### 4. Modularization and decoupling

Current state:

- The modularization is already meaningful:
  - shared domain/application packages
  - API and worker as separate composition roots
  - focused automation adapters in `packages/infrastructure/src/automation/**`

Judgment:

- Do not split services further.
- The repo already demonstrates “modular monolith with worker separation” well enough.

Small worthwhile addition:

- Add one ADR that explains the current dual automation model:
  - local/scale path: BullMQ worker + Redis
  - demo cloud path: Cloud Scheduler -> authenticated internal API jobs

That improves clarity without adding fake complexity.

### 5. Reliability testing

Current state:

- Unit coverage is solid for domain/application/worker logic.
- Current API “e2e” tests are HTTP-level tests against mocked Supabase, not real infra-backed end-to-end flows.
- There are no checkout/webhook tests and no DB-backed concurrency tests.

Best focused test to add:

- `payment/webhook replay idempotency` is the best first failure-mode test.
- `stock reservation concurrency` is the best second test if you have more time.

Rejected option:

- Broad benchmarking/load-test work is not justified yet.
- One or two focused failure-mode tests would prove better backend judgment.

### 6. AWS and cloud deployment readiness

Current state:

- The cloud story is real, but it is `GCP`, not `AWS`.
- AWS exposure exists only through the S3-compatible storage adapter.

Judgment:

- Do not add an AWS deployment path just to match the job description.
- The smallest useful IaC addition is inside the current GCP path:
  - stronger deploy verification
  - clearer worker image story for the scale stack
  - better documentation of what is demo-only vs reference-scale

### 7. Data architecture

Current state:

- Strongest existing evidence:
  - explicit order/payment tables
  - RLS policies
  - atomic RPCs
  - optimistic concurrency
  - durable webhook-event log
- Weakest current evidence:
  - payment-row idempotency is incomplete
  - request-scoped RLS propagation is documented as done but not implemented
  - current tests do not exercise database behavior against a real DB

Recommended data additions:

- Unique payment-event constraint plus idempotent insert handling
- One or two operational indexes for:
  - stale-order cleanup (`status`, `created_at`)
  - any high-frequency reconciliation query that becomes selective enough to justify it later
- Correct the docs around RLS propagation before claiming strict `auth.uid()` flows

## D. Best Implementation Sequence

### If you only have half a day

Implement:

- `payment/webhook idempotency hardening`

Why first:

- It is the highest-signal backend improvement for the least effort.
- It tightens a real commerce reliability edge case and is easy to explain in interviews.

### If you have one weekend

Implement:

1. `payment/webhook idempotency hardening`
2. `minimal observability foundation`

Why this pair:

- Together they materially improve both reliability and operational maturity.
- They are easy to demo honestly with tests, logs, and a short runbook.

### If you have one week

Implement:

1. `payment/webhook idempotency hardening`
2. `minimal observability foundation`
3. `low-stock alert hardening with durable dedup + preferences`

Why this set:

- It gives you a strong backend/platform/ecommerce story across API, worker, data, and cloud operations.

### If you want to keep improving the project over the next month

Focus next on:

1. `one real DB-backed reliability test`
2. `Cloud Run reference deployment hardening and proof`
3. `ADR/runbook cleanup for automation paths, webhook replay, and deployment validation`
4. optional later: `locally validated Kubernetes reference`, only if you can keep the scope honest and small

## E. Portfolio Cleanup

### README edits

Recommended edits:

- Replace the `infra/` description in the workspace tree so it reflects the current Terraform, Docker, and scripts content.
- Add a short note that the demo cloud path uses `Cloud Run + Cloud Scheduler`, while the higher-scale reference path uses `Redis + worker VM`.
- Clarify that current HTTP “e2e” tests are mocked-collaborator tests, not full environment-backed end-to-end tests.
- Keep the AI-assisted workflow note, but keep it clearly about engineering workflow, not product capability.

### Architecture-diagram updates

Update the diagrams to show:

- `Demo path`: Cloud Scheduler -> authenticated internal API jobs -> shared use cases
- `Scale reference path`: API + worker + Redis/Memorystore
- Remove or soften any implication that Kubernetes is a current deployment target in this repo
- Remove or soften any implication that Stripe Connect is already wired

### ADRs or runbooks worth adding

- ADR: `Automation execution modes (demo Cloud Scheduler vs scale BullMQ worker)`
- Runbook: `Replay a Stripe webhook locally and verify idempotent behavior`
- Runbook: `Validate /health and internal job endpoints after a demo deploy`
- Runbook: `Local worker smoke test with Redis`

### Screenshots or demo evidence worth capturing

- `/health` output showing dependency state
- Bull Board screen in local/dev mode
- Terraform PR evidence:
  - `infra-lint`
  - `Infracost` comment
- Worker logs from payment reconciliation or stale-order cleanup
- Stripe CLI replay showing duplicate event handled safely after the recommended payment-idempotency improvement

### Stale documentation to remove or rewrite

- `README.md` workspace note that `infra/` is empty/reserved
- `docs/ARCHITECTURE.md` statements that `infra/terraform` is planned/not created
- `docs/ARCHITECTURE.md`, `docs/DECISIONS.md`, and `docs/STRIPE_SETUP.md` language that makes Stripe Connect sound active
- `docs/IMPLEMENTATION_PLAN.md` claim that request-scoped JWT propagation is complete
- `docs/IMPLEMENTATION_PLAN.md` claim that remote `auth.getUser(token)` is the current auth baseline
- `docs/DECISIONS.md` claim that worker business logic is still pending

### Inaccurate or overly strong claims to soften

- “Production-oriented” is fine; “production-ready” is not.
- “Cloud deployment reference path exists” is accurate; “highly available production deployment” is too strong.
- “Basic health checks and alerting scaffolding exist” is accurate; “full observability” is not.
- “Stripe payments with webhook handling” is accurate; “Stripe Connect multi-vendor splitting” is not yet.

### Accurate portfolio bullets after the recommended improvements

- Built a TypeScript modular-monolith ecommerce backend with a NestJS API, standalone worker, and shared Clean Architecture packages for domain, application, and infrastructure concerns.
- Implemented atomic order persistence, batched stock reservation, Stripe webhook handling, and idempotent payment-event recording backed by PostgreSQL/Supabase migrations.
- Authored GCP demo and scale reference deployments with Terraform, GitHub OIDC, Cloud Run, Cloud Scheduler, Redis/Memorystore, and operator-focused health and alerting foundations.

### Accurate resume bullets after the recommended improvements

- Built a TypeScript ecommerce backend with shared domain/application layers, a NestJS REST API, and worker-driven automation for payment reconciliation, stale-order cleanup, and low-stock alerts.
- Improved payment reliability by adding durable webhook idempotency, transactional order persistence, and focused failure-mode tests around replay and concurrency-sensitive flows.
- Defined Terraform-based GCP reference deployments using Cloud Run, Cloud Scheduler, Redis/Memorystore, Cloudflare, and GitHub OIDC, with practical health checks and deployment validation runbooks.

### Short README section: “What this project demonstrates”

Suggested copy:

> This project demonstrates how I structure a TypeScript backend around explicit domain and application boundaries, then harden it with transactional data changes, background-job workflows, cloud deployment scaffolding, and pragmatic operational tooling. It is a portfolio project under active development, so the code is intentionally honest about what is implemented today versus what remains reference architecture or roadmap work.

## F. Proof-of-Experience Audit

| Capability                       | Current public evidence                                                                                                    | Missing evidence                                                                                | Strongest low-effort improvement                                                   | Can the project currently support a resume claim?        | Exact safe wording for that claim                                                                                                                                                          |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- | -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| TypeScript backend systems       | API, worker, and shared packages are all TypeScript; tests pass in backend packages                                        | More failure-mode proof across boundaries                                                       | Add one cross-cutting reliability test                                             | `Yes`                                                    | `Built a TypeScript backend with separate API and worker runtimes backed by shared domain, application, and infrastructure packages.`                                                      |
| Scalable REST APIs               | NestJS controllers, auth, pagination/filtering, throttling, Cloud Run deployment scaffolding                               | Load/perf proof, stronger runtime observability                                                 | Add request logging + one focused throughput/failure test                          | `Only narrow claim`                                      | `Built a modular NestJS REST API with auth, pagination/filtering, and Cloud Run deployment scaffolding.`                                                                                   |
| Modular architecture             | Clean Architecture packages and adapter boundaries are visible in repo structure and code                                  | One concise ADR explaining current deployment/runtime split                                     | Add ADR for automation execution modes                                             | `Yes`                                                    | `Structured the backend as a modular monolith with explicit domain, application, and infrastructure boundaries.`                                                                           |
| Ecommerce workflows              | Orders, checkout, webhooks, payment reconciliation, stale-order cleanup, low-stock alerts                                  | Stronger tests around replay and transactional edge cases                                       | Payment/webhook idempotency hardening                                              | `Yes`                                                    | `Implemented core ecommerce backend flows including checkout, order lifecycle updates, Stripe webhook handling, and worker-driven operational workflows.`                                  |
| Payment/webhook reliability      | Signature verification, webhook-event log, atomic order confirm path                                                       | Payment-row idempotency and replay tests                                                        | Unique payment-event handling + replay tests                                       | `Only narrow claim`                                      | `Implemented Stripe webhook verification and durable webhook-event deduplication for order confirmation flows.`                                                                            |
| Queues and workers               | BullMQ queue adapter, worker runtime, scheduler, three real workflows                                                      | Durable cross-instance dedup for low-stock alerts; more proof under failure                     | Finish low-stock alert hardening                                                   | `Yes`                                                    | `Built a Node.js worker and Redis/BullMQ job infrastructure for reconciliation, cleanup, and alerting workflows.`                                                                          |
| Observability                    | Health endpoint, exception logging, worker structured logs, Terraform alerting scaffolding                                 | Request logging wiring, correlation IDs, trace export, queue metrics                            | Minimal observability foundation                                                   | `Only narrow claim`                                      | `Added basic health checks and logging foundations, plus Terraform monitoring/alerting scaffolding for the cloud reference stack.`                                                         |
| Kubernetes / autoscaling         | Cloud Run min/max instance config exists in Terraform                                                                      | No Kubernetes manifests, HPAs, or validated autoscaling behavior                                | Harden Cloud Run path instead of adding Kubernetes                                 | `No` for Kubernetes; `Only narrow claim` for autoscaling | `Defined Cloud Run scaling limits in Terraform for demo and reference deployments.`                                                                                                        |
| AWS / cloud deployment           | GCP Terraform and GitHub OIDC deploy flow are real; S3 adapter exists                                                      | No AWS deployment path or AWS IaC                                                               | Keep claim GCP-specific; optionally add worker-image CI and smoke checks           | `Only narrow claim`                                      | `Authored Terraform-based GCP deployment references using Cloud Run, Cloud Scheduler, Cloudflare, and GitHub OIDC.`                                                                        |
| Relational data modeling         | Supabase/Postgres schema, RLS, atomic RPCs, payments table, webhook log                                                    | Real DB-backed concurrency tests and a few idempotency constraints                              | Add payment-event uniqueness and one DB-backed reliability test                    | `Yes`                                                    | `Modeled ecommerce orders and payments in PostgreSQL/Supabase with transactional SQL functions, RLS, and optimistic-concurrency protections.`                                              |
| NoSQL exposure                   | Redis cache and BullMQ queue usage                                                                                         | No broader NoSQL/document-store evidence                                                        | Keep claim explicitly to Redis                                                     | `Yes`                                                    | `Used Redis for caching and background-job queueing alongside PostgreSQL.`                                                                                                                 |
| Testing strategy                 | 67 test files; backend unit suites passed; CI runs tests                                                                   | Real DB-backed reliability coverage; checkout/webhook tests; current “e2e” naming is overstated | Add one real DB-backed reliability test and relabel mocked HTTP tests more clearly | `Only narrow claim`                                      | `Built unit and HTTP-level integration tests across domain, application, worker, and API layers, with additional DB-backed reliability tests planned.`                                     |
| CI/CD                            | CI, secret scan, deploy, Terraform validate, Infracost workflows                                                           | Worker deploy automation and stronger deploy smoke proof                                        | Harden deploy/runbook path                                                         | `Yes`                                                    | `Configured GitHub Actions for secret scanning, build/lint/type-check/test, Terraform validation, cost diffing, and GCP API deployment.`                                                   |
| Security posture                 | Auth guards, ownership checks, RLS policies, webhook signature verification, least-privilege GCP identity design, Gitleaks | Request-scoped RLS propagation is not implemented; docs overstate a few controls                | Correct docs and tighten payment/alert idempotency                                 | `Only narrow claim`                                      | `Applied pragmatic backend security controls including JWT auth guards, ownership checks, webhook signature verification, secret scanning, and least-privilege infrastructure identities.` |
| AI-assisted engineering workflow | Public AI-assisted note plus repo-scoped agent guidance                                                                    | Stronger public artifacts of how AI is used in practice, if desired                             | Keep claim narrow and workflow-focused                                             | `Yes`                                                    | `Used AI-assisted development with repo-scoped guardrails while keeping architecture decisions, review, and final code quality developer-owned.`                                           |

## Recommended First Move

If you want the single best next step, implement `payment/webhook idempotency hardening` first.

It has the best ratio of:

- backend/platform relevance
- implementation speed
- honest portfolio value
- testability
- interview explainability

It also avoids the biggest overengineering trap in this repo: adding Kubernetes or extra service splits before the existing commerce reliability story is fully proven.
