# Shared engineering guide

Use the [root workspace map](../AGENTS.md#find-the-owner) to select the relevant guides. The user’s task and explicit constraints come first. These rules apply across the repository. Local guides add detail for their subtree, with the closest guide taking precedence among local guides. Copilot files point to the same instructions. Flag contradictions and verify behavior against the checked-out source, tests and manifests.

## Clean Architecture and SOLID

EcomSaaS has a modular API, an optional worker and two Next.js apps. See the [architecture](ARCHITECTURE.md#system-architecture) for runtime paths and [decisions](DECISIONS.md) for rationale. Use the [active milestones](IMPLEMENTATION_PLAN.md#active-delivery-milestones) for sequencing. Historical schedules and parked features are not implementation evidence. Check [workspace membership](../pnpm-workspace.yaml) and manifests. Do not import planned packages unless the task creates them. Keep refactoring focused on the requested workflow.

- Keep business rules in domain models, orchestration behind narrow application ports, and I/O in adapters. Wire concrete dependencies in Nest modules and worker startup. Keep DTOs free of business behavior.
- In production TypeScript, use declared `@ecomsaas/*` exports across workspaces and keep relative imports inside `src`. Production `domain` has no runtime dependencies. `contracts` and `application` can each import only `domain` outside their own sources. Check the [dependency rules](../scripts/ops/tests/architecture.test.mjs) and [ESLint restrictions](../eslint.config.js) before adding imports.
- Follow existing focused use cases and extension points. Check that every adapter still fulfills the port, including failure, retry and concurrency semantics. Test the behavior in addition to checking import direction. Extend boundary checks when introducing a workspace.
- For a wire change, compare the DTO, parser, API mapper and consumers. For a database change, check direct client queries, roles, RPC callers and deployment readiness. For a job, check both producers and consumers. Change only the affected pieces.

## Validate from the repository root

Use the Node version in [`.nvmrc`](../.nvmrc) and the pnpm version in [`package.json`](../package.json). Install with `pnpm install --frozen-lockfile`. Paths in local guides are relative to the guide. Run commands from the repository root.

1. Run the focused checks in the relevant guides. A direct `pnpm --filter` script does not build upstream packages automatically. Build dependencies first on a clean checkout, for example `pnpm --filter @ecomsaas/api... build`. Rebuild changed packages before testing consumers of `dist`.
2. For non-trivial code changes, run `pnpm build`, `pnpm type-check`, `pnpm test` and `pnpm lint`. The full workspace includes [Foundry](../blockchain/contracts/AGENTS.md). Run `node --test scripts/ops/tests/architecture.test.mjs` for architecture and dependency checks.
3. Check [CI](../.github/workflows/ci.yml) for additional suites. API e2e, browser, SQL, Docker and delivery checks run separately from `pnpm test`. For browser changes, build both clients first and run `node --test test/browser/*.test.mjs` with Chrome and the local fixtures. Treat [commerce benchmarks](COMMERCE_BENCHMARKS.md) as opt-in local tests with simulated payments. Separate in-memory results from HTTP results and hosted capacity.
4. For documentation-only work, verify paths, anchors, commands and claims against source. Check the changed Markdown with Prettier and run `git diff --check`.

For every change, report what ran, what failed or was skipped, and why.

## Operational boundaries

- Use placeholders in examples. Keep real credentials, tokens, personal data and key material out of source, logs, fixtures, build contexts and reports. Load only explicitly allowed settings. Preserve [Gitleaks scanning](../.github/workflows/ci.yml) and narrowly justify any [allowlist](../.gitleaks.toml) exception. Treat exposed credentials as compromised, arrange immediate rotation and follow [security reporting](../SECURITY.md).
- For checkout, order access, throttling and logging changes, follow [commerce verification](M3_SECURITY_VERIFICATION.md) and [restricted diagnostics](CHECKOUT_DIAGNOSTICS.md). Use server-issued request IDs and opaque links. Never log raw URLs, requests, payment data or provider exceptions.
- Use isolated fixtures for validation. Keep real migrations, publishing, deployment, email delivery and alert routing separate from local checks. Follow the relevant runbook for an authorized operation.

## Keep guidance accurate

- Edit sources and configuration. Leave `dist`, `.next`, `out`, `.turbo`, `*.tsbuildinfo` and Foundry cache outputs to the build tools.
- Update behavior docs with the change, [the implementation plan](IMPLEMENTATION_PLAN.md) when project status changes, and the [README](../README.md) when user-facing scope changes. Link evidence instead of copying milestone status or test counts into instructions.
- Keep shared rules here and workspace rules with their source. Add a deeper guide only when the subtree has distinct decisions or checks that would be easy to miss. Link it from its parent. Keep [commits](COMMIT_GUIDE.md) logically scoped and use Conventional Commits with a scope.
