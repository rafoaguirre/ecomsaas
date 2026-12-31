# Database operator tools

[This manifest](package.json) pins the Supabase CLI as a development dependency. The root `pnpm run supabase --version` selects the local binary. Keep the CLI out of backend dependencies and images. Update the workspace lockfile with any pin change.

## Changing the upgrade workflow

- [Preflight](../../scripts/ops/migration_preflight.py) is read-only. Keep project identity, clean input, CLI version, verified connection, migration history and dry-run checks together. Pass the CLI a temporary, tightly scoped `PGPASSFILE`. Never put passwords in arguments, URLs or CLI output.
- [Apply](../../scripts/ops/apply_migrations.py) requires the exact approved sequence. Stage one executable migration per push, guard earlier filenames against replay, omit future files and recheck history and the remaining plan after every write. Stop on uncertain results. An earlier step may already have committed.
- For an authorized operation follow the [existing-project runbook](../../README.md#upgrade-an-existing-project). Empty-project bootstrap has a separate procedure. Neither is a local validation step.

Run `python3 -B -m unittest discover -s scripts/ops/tests -p 'test_migration_preflight.py'` for the guard. For CLI or [migration](../../supabase/AGENTS.md) changes, run `pnpm test:db-cli` from a clean set of migration inputs. [The harness](../../test/db/cli-install.sh) uses local disposable PostgreSQL and PostgREST containers, Bash, Python 3.10+ and OpenSSL with `-addext`.
