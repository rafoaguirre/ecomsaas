# Supabase schema and access

The [PGlite test installer](../test/db/fixtures/install.mjs) applies `migrations/*.sql` in filename order. Search for the latest definition and every caller of an RPC or policy before editing. Add a forward migration with a unique 14-digit prefix and a lowercase snake_case suffix. Keep recorded migrations and historical upgrade fixtures intact.

## Review the actual caller

- The API and worker use a privileged client. Keep explicit filters in service queries, including the [catalog view](migrations/20261224000001_catalog_integrity.sql). The web apps also read directly under row-level security. Test both access paths with unrelated buyers and stores.
- Keep direct store details owner-scoped. [buyer_store](migrations/20261228000002_seller_address_visibility.sql) checks the persisted order and authenticated buyer. [Paid revenue](migrations/20261228000001_vendor_paid_revenue.sql) counts each eligible order once per currency using the first matching receipt. For definer functions, pin the search path, qualify objects and restrict execution explicitly.
- Preserve row locks, comparison of reviewed fields and atomic stock and order writes. The [store settings RPC](migrations/20261229000001_store_settings.sql) uses `PT409` to surface conflicts over PostgREST. Check each adapter's error mapping separately.
- Preserve the [legacy boolean and v2 JSON notification claims](../test/db/notification-upgrade.test.mjs) and earlier readiness probes for rollback. For new required capabilities, coordinate [schema checks](../packages/infrastructure/src/database/backend-readiness.ts), the [release verifier](../scripts/ops/release_portainer.py), grants and [upgrade instructions](../README.md#backend-compatibility).

Keep [demo catalog imports](../scripts/ops/demo-catalog.sql) operator-run and insert-only. Follow the [preview procedure](../docs/PORTFOLIO_DEMO.md#import-three-shops-and-18-products) separately from migrations.

Run `node --test test/db/*.test.mjs` for PGlite clean installs, upgrades and policy checks. For migrations also run `pnpm test:db-cli` using the [database tools guide](../tools/db/AGENTS.md). Keep the real HTTP store-conflict check alongside SQL and API tests.
