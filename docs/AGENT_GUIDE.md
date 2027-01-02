# Shared engineering rules

Trace a real caller. Verify assumptions against code and tests. Leave generated files to build tools.

- Keep domain free of runtime dependencies. In production, application and contracts import only local code and domain. Use declared workspace exports. Wire adapters to narrow ports in Nest modules or worker startup.
- Check wire changes across DTOs, parsers, mappers and consumers. Both clients read Supabase directly. Test row policies separately from privileged API and worker access.
- Use isolated fixtures and placeholders. Allowlist settings. Keep secrets and personal data out of commits, builds and logs. Preserve Gitleaks. Exclude raw requests and provider errors from [traces](CHECKOUT_DIAGNOSTICS.md#boundaries). Live migrations, publishing, deployment and external delivery require explicit authorization.

## Verify from the root

Use `.nvmrc` and pinned pnpm. Install with `pnpm install --frozen-lockfile` when needed.

- For docs alone, verify claims, links and commands. Check changed Markdown with Prettier and run `git diff --check`.
- For focused code changes, run available test, lint and type-check scripts in affected workspaces and consumers. Build missing or changed dependencies first with `pnpm --filter '<consumer>^...' build`.
- For broad changes or releases, run `pnpm build`, `pnpm type-check`, `pnpm test` and `pnpm lint`. Skip duplicate workspace checks.

Run affected [integration suites](../.github/workflows/ci.yml) separately. For `test/browser`, build the clients each selected spec exercises and use `node --test` with Chrome. For payments or authorization, select relevant [commerce checks](M3_SECURITY_VERIFICATION.md#what-the-checks-establish). For dependency or boundary changes run `node --test scripts/ops/tests/architecture.test.mjs`.

Update affected docs and [milestones](IMPLEMENTATION_PLAN.md#active-delivery-milestones) when status changes. Use [scoped commits](COMMIT_GUIDE.md). Report results and explain skips or failures.
