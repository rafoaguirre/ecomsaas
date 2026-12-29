# Copilot Instructions — EcomSaaS Monorepo

Use `docs/AGENT_GUIDE.md` as the primary instruction source for this repository.

## Required Context

1. `docs/AGENT_GUIDE.md`
2. Relevant architecture and planning docs when needed:
   - `docs/ARCHITECTURE.md`
   - `docs/IMPLEMENTATION_PLAN.md`
   - `docs/DECISIONS.md`
3. Package-level overrides when editing package internals:
   - `packages/domain/.github/copilot-instructions.md`
   - `packages/contracts/.github/copilot-instructions.md`

## Current Delivery Context

- For [order progress and fulfillment](../docs/PORTFOLIO_DEMO.md#check-order-progress-and-fulfillment), use `vendorTransitions` for available actions. Preserve shipping inputs after a rejected update and keep payment status separate from delivery progress.
- Use the [existing storefront](../docs/PUBLIC_PORTFOLIO.md) for the opt-in guest demo. Keep both original hosts behind Access and [alternate origins](../docs/PORTAINER_DEPLOYMENT.md#alternate-private-origins) confined to the private profile. Preserve the restricted service query, guest-only cart and simulated completion. Run the portfolio router tests after building both clients. They check the rendered catalog against the release verifier. Publication requires separate staging and approval.
- Keep shopper reads on [the filtered catalog](../supabase/migrations/20261224000001_catalog_integrity.sql). Check the store and product before pagination or rendering. Preserve owner access to hidden records, compare only the edited fields under lock and keep first-store setup separate from deliberate store creation.
- For [inventory changes](../docs/PORTFOLIO_DEMO.md#manage-inventory), compare the entire original count, tracking flag and threshold under lock. Omit unchanged inventory from catalog edits. Keep missing-page navigation usable before the browser settings script mounts.
- Keep the [portfolio demo](../docs/PORTFOLIO_DEMO.md) opt-in. The catalog is operator-run and insert-only. The test listener provisions signing automatically. Keep the tunnel optional and runtime credentials out of builds.
- Keep the API and worker aligned on BullMQ 6 with the compatible Bull Board adapter. Review [queue migration and rollback](../docs/PORTAINER_DEPLOYMENT.md#queue-upgrade-and-rollback) and run the API and worker image tests on isolated networks for queue changes.
- Preserve the [vendor image flow](../docs/PORTFOLIO_DEMO.md#manage-a-product-image). Authenticate and check ownership before processing, keep file validation and re-encoding in the API, compare gallery changes under the catalog lock and keep unrelated edits independent. Preserve the price and retry checks in the shared product form.
- Keep [storefront image origins](../docs/PORTAINER_DEPLOYMENT.md#storefront-image-origins) runtime-configurable. Only bundled catalog artwork goes through the server optimizer. Keep development Redis authenticated and published Compose ports on loopback.
- Follow the December 2026 milestones in [the implementation plan](../docs/IMPLEMENTATION_PLAN.md). Prioritize release proof, durable resumable checkout, operational visibility and measured performance, then a polished commerce demo and bounded read-only copilot.
- Keep the [commerce benchmarks](../docs/COMMERCE_BENCHMARKS.md) opt-in and local. Keep the PGlite service baseline separate from the disposable HTTP checks. Simulate payments in both. Verify hosted capacity separately.
- Follow the [M3 security checks](../docs/M3_SECURITY_VERIFICATION.md) when changing order access, checkout limits, trace redaction or browser responses. Exercise the API and direct database reads separately. Hosted monitoring, delivery and capacity need independent evidence.
- Keep Supabase authentication, the modular API and worker, and the existing deployment profiles. Scope architecture improvements to an active feature or a demonstrated operational need.
- Keep the [pinned migration CLI](../tools/db/package.json) isolated from backend images. Use the [read-only preflight and explicit upgrade](../README.md#upgrade-an-existing-project) for existing projects. Pass only a private, scoped password file to the CLI. Stage one approved SQL file per write and verify the remaining plan. Test with `pnpm test:db-cli`.
- Keep [health limits](../docs/PORTAINER_DEPLOYMENT.md#health-diagnostics) scoped to the probe route. Isolate rate-limit expiry by route, client and policy. Never reuse a completed check or relax limits on checkout.
- The [Portainer test release](../docs/PORTAINER_DEPLOYMENT.md) is operator-initiated. Keep builds free of server credentials and the deployment endpoint outside CI. Use the private API origin only for server requests. Keep browser origins public and Redis isolated from web clients. Preserve the separate three-service backend stack.
- Use the [shared commerce role policy](../packages/domain/src/commerce-roles.ts) and the same [payment approval checks](../clients/storefront/src/lib/payment-approval.ts) for new and resumed checkout. Keep receipt checks read-only on the server and retain unresolved attempts.
- The [M1 rehearsal](../docs/M1_RELEASE_PROOF.md) verified a deployed browser journey and isolated database and image recovery. Order email delivery is deferred. M1.5 and [M2 acceptance](../docs/STRIPE_SETUP.md#private-checkout-acceptance) passed. [M3 local demo acceptance](../docs/COMMERCE_BENCHMARKS.md#local-demo-acceptance) passed. M4 is active. Use [restricted checkout traces](../docs/CHECKOUT_DIAGNOSTICS.md) with server-issued request IDs and opaque links. Never log raw URLs, payment payloads, secrets, personal data or provider exceptions. A private API checkout trace passed with simulated mail. Keep the [operator command](../docs/OPERATIONS.md) read-only and independent of startup. Report missing sources instead of zeroes. Keep [collection](../infra/monitoring/README.md) opt-in and verify hosted alerts separately. Preserve [email holds](../docs/PORTAINER_DEPLOYMENT.md#order-email-holds) on uncertain receipts and reuse the same provider key across order retries. Verify [migration history](../README.md#database-setup) and check for container restarts before upgrades. Keep [buyer cancellation](../docs/STRIPE_SETUP.md#buyer-cancellation-and-support) private and preserve stock on uncertain payments. M2 [order recovery](../packages/application/src/use-cases/orders/RecoverCheckout.ts) reuses attached intents only. Keep [shipping corrections](../docs/STRIPE_SETUP.md#correct-shipping-on-an-unpaid-order) limited to an explicitly reviewed unpaid reservation. Require a fresh approval for each Pay action and preserve carts without a matching receipt. Treat a checkout conflict as a link for review only. Never replay a refused attempt as a new purchase. Cloud and capacity verification remain separate.
- Treat phase numbers as backlog organization. The historical week schedule and June alignment audit do not define current delivery dates or open findings.

## Copilot-Specific Expectations

- Prefer minimal, scoped changes over large speculative scaffolding.
- Do not import planned packages that do not exist yet unless explicitly creating them as part of the task.
- Never commit real secrets/tokens/credentials; use placeholders in docs/examples.
- Assume CI secret scanning is mandatory (Gitleaks) and keep allowlist changes minimal and explicit.
- For non-trivial changes, run and report:
  - `pnpm build`
  - `pnpm type-check`
  - `pnpm test`
  - `pnpm lint`
- Run `node --test scripts/ops/tests/architecture.test.mjs` to check workspace direction, public exports and cycles.
- After `pnpm build`, run `node --test test/browser/*.test.mjs` for vendor form changes. The tests use Chrome with a temporary profile and simulated local services.
- Exercise store conflicts over real PostgREST with `pnpm test:db-cli`. Keep the HTTP 409 check alongside the SQL and API tests because the transport can retry serialization failures.
- Keep docs in sync when implementation status changes.
- Deployment changes also require the offline Terraform/delivery regression checks and PostgreSQL recovery tests under `infra/tests`, `scripts/ops/tests`, and `test/db`. Use the [workspace CLI](../README.md#database-setup) and run `pnpm test:db-cli` for migration or CLI changes. Apply migrations through [commerce readiness](../supabase/migrations/20261229000002_commerce_readiness.sql) and release the matching API and clients together. Keep full addresses opt-in for public store details and available on the buyer’s own invoice. Preserve the schema startup check and opt-in demo deployment. Keep production credential files excluded from Git and Docker contexts.
- Container regression checks start the default image command. Preserve both notification RPC contracts across upgrades. Follow the documented consumer-drain and rollback procedure when changing schema or queue ownership.
- Recovery upgrades require forward migrations for previously recorded versions and tests using those earlier definitions. Rollout checks must verify serving traffic and digest after deployment, including a service pinned by rollback.
