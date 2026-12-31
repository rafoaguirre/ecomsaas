# Shared runtime adapters

This package implements external integrations for the [API](../../backends/api/AGENTS.md) and [worker](../../backends/worker/AGENTS.md). It can depend on domain and application. Keep use-case policy in application and Nest wiring in the API. The package root exports only a version. Use public subpaths such as `/automation`, `/queue` or `/database`. Match [tsup entries](tsup.config.ts), barrels and [package exports](package.json) when adding one.

- [Automation adapters](src/automation/index.ts) serve both runtimes. Check SQL callers and test stale or missing evidence as well as success. Keep [schema readiness](src/database/backend-readiness.ts) aligned with [migration and rollback checks](../../supabase/AGENTS.md).
- [Email handlers](src/email/EmailJobHandlers.ts) reuse the channel and event key across order retries. [Delivery claims](src/automation/SupabaseNotificationDeliveryStore.ts) use lease tokens. Only the holder of the current pending claim may mark delivery or failure. Preserve the differences between already sent, busy, held and failed. Uncertain receipts must remain [on hold](../../docs/PORTAINER_DEPLOYMENT.md#order-email-holds).
- [BullMQQueue](src/queue/BullMQQueue.ts) recognizes retry and permanent failures by name across bundles. Keep busy jobs delayed and preserve deferred startup. Keep BullMQ versions aligned across this package, the API and worker. Check the Bull Board adapter and [API and worker images](../../infra/AGENTS.md) for queue changes.
- Use [CommerceTrace](src/tracing/CommerceTrace.ts) for restricted commerce events. The [collector](../../scripts/ops/collect_checkout.py) accepts a subset of terminal decisions. Check its allowlist and tests when changing traced outcomes. Sanitize Redis errors.

Run `pnpm --filter @ecomsaas/infrastructure test` and exercise the affected consumer. For notification changes also run `node --test test/db/notification-upgrade.test.mjs`.
