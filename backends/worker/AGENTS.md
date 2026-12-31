# Background worker

[main.ts](src/main.ts) composes the standalone Redis worker. [config.ts](src/config.ts) resolves `WORKER_MODE`. `consumer` registers processors, `scheduler` only enqueues, and `all` does both. Keep one scheduling source per deployment. The [API invoker](../api/src/internal-jobs/internal-jobs.controller.ts) can also dispatch jobs or run them directly.

## Follow a job

- Keep [job names and defaults](../../packages/application/src/ports/automation.ts), [cron payloads](src/scheduler.ts), [processors](src/processors.ts) and API dispatch in sync. Job runners wire application use cases to [shared adapters](../../packages/infrastructure/AGENTS.md). Several worker files only re-export those adapters.
- Preserve the production schema check when Supabase is configured. Keep automation and email queues distinct and aligned with the [API names](../api/src/redis/redis.module.ts). Email consumption here requires Supabase. Check `EMAIL_CONSUMER_ENABLED` in the API when moving ownership. Defer processing until `BullMQQueue.startTogether` succeeds. Stop cron and close queues on shutdown.
- Missing runners should fail jobs visibly. BullMQ persists thrown errors, so sanitize provider failures. Keep email leases and retry holds intact across restarts.
- [Stale cleanup](../../packages/application/src/use-cases/orders/ProcessStaleOrderCleanup.ts) verifies attached intents and claims cancellation before releasing recorded reservations. A direct order marked `not_started` can expire without a provider call. A missing intent after setup started requires review.
- [Operations reporting](src/operations/main.ts) is a separate read-only entry point. Never import worker startup or load local secrets there. Report an unavailable source separately from a zero count. Preserve the [exit codes and metrics](../../docs/OPERATIONS.md).

Run `pnpm --filter @ecomsaas/worker test`. After building the worker, run `node --test scripts/ops/tests/operations.test.mjs scripts/ops/tests/worker-startup.test.mjs` for runtime changes. For queue changes follow the [image and rollout checks](../../infra/AGENTS.md).
