# Scheduled and queued jobs

- Use one scheduler. The API can also run jobs directly. Keep automation and email queues separate. Align payloads and API email ownership (`EMAIL_CONSUMER_ENABLED`). In production check configured Supabase schema before `BullMQQueue.startTogether`. Sanitize persisted failures.
- Stale cleanup verifies attached intents and claims cancellation before releasing stock. Direct orders marked `not_started` can expire locally. A missing intent after setup started needs review.
- Keep operations reporting read-only. Distinguish unavailable data from zero.

After building the worker, test startup and reporting changes with `node --test scripts/ops/tests/worker-startup.test.mjs scripts/ops/tests/operations.test.mjs`.
