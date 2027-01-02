# Shared API and worker adapters

Expose subpaths through tsup and package exports. The root exports only a version.

- Reuse email event keys on retry. Only the current lease holder may finish a pending delivery. Hold uncertain receipts. For notification changes run `node --test test/db/notification-upgrade.test.mjs`.
- BullMQ matches errors by name across bundles. Delay busy jobs and defer startup. Align versions with both runtimes and Bull Board. Smoke-test API and worker images on queue changes.
- Check `CommerceTrace` outcomes against the collector allowlist in `scripts/ops/collect_checkout.py`. Keep schema readiness aligned with release checks.
