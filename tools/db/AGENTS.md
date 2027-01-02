# Migration tooling

Keep the pinned Supabase CLI outside runtime images. Use `pnpm run supabase --version` locally.

- Preflight is read-only. Verify target, history, clean inputs and dry run. Use a temporary scoped `PGPASSFILE`.
- For an [authorized upgrade](../../README.md#upgrade-an-existing-project), stage one approved migration per push. Prevent replay and recheck history and remaining steps after each write. Stop on uncertainty.

For CLI or migration changes run `pnpm test:db-cli` with disposable local Docker containers. For guard changes run `python3 -B -m unittest discover -s scripts/ops/tests -p 'test_migration_preflight.py'`.
