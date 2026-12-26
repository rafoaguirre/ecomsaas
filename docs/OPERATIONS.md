# Private operations check

Run this check when investigating a purchase, missing order email or slow queue. It reads aggregate counts from the database and the two BullMQ queues. It can also supply an existing private monitoring system. It opens no listener and starts no consumers or schedulers.

## Run one sample

Use the console of the **worker** container on a queue-enabled deployment. Run one of these commands from the image's working directory.

```sh
node dist/operations.js
node dist/operations.js --prometheus
```

Use the existing worker environment. Do not copy credentials into arguments, grant dashboard access to customers or publish the output. Counts span the whole deployment. The observer does not load dotenv files or contact a secrets provider. It needs the worker's Supabase origin and service credential, its Redis connection and both queue names. The in-memory demo profile has no persistent worker.

The [migration](../supabase/migrations/20261226000002_operator_health.sql) adds one read-only function. Apply it through the [reviewed upgrade procedure](../infra/terraform/README.md#backend-upgrade-and-rollback). The service role can execute it. Anonymous and authenticated clients cannot. Keep the function on image rollback. API and worker startup still use the previous readiness check. An older schema will produce an unavailable database source.

| Exit | JSON status            | Operator action                                                                                                                                                                  |
| ---- | ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0    | `ok`                   | No selected exception was observed. Check worker readiness and scheduler activity separately.                                                                                    |
| 1    | `attention`            | Review the named entries in `problems`. Match each one to the checks below.                                                                                                      |
| 2    | `unknown` or no report | Treat the sample as incomplete. Check `missing`, configuration, connectivity, privileges and the migration. A failed source has a null count group. Other findings still matter. |

A valid report contains `type: operations.v1`, a UTC time, status, problems, missing sources and counts grouped by `database`, `email` and `automation`. The three reads run independently. Counts can overlap. The check has a ten-second overall deadline. It rejects verbose driver logging and disabled TLS verification. Treat a timeout, malformed output or absent worker as an unavailable check.

## Investigate a payment

| Signal                                   | Meaning and next check                                                                                                                                                                                                      |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `setup_unresolved`                       | A placed Stripe order at least five minutes old has no linked intent. Compare the private [checkout trace](CHECKOUT_DIAGNOSTICS.md), setup evidence and provider records. A delayed reply can hide an existing intent.      |
| `payment_review`, `paid_without_receipt` | Review is required or a paid summary lacks a matching Stripe ledger receipt. Verify the store, order, intent, amount and currency before fulfillment.                                                                       |
| `payment_failed`                         | A placed order is failed, or its open intent has a failed ledger entry from the last hour. A decline webhook can leave the order pending. Check for a later success and avoid treating every decline as an outage.          |
| `payment_stale`, `cancellation_claims`   | A placed order with an attached intent is still unresolved at 72 hours, or a cancellation claim exists. Check whether the claim clears after the request. Compare reservation and cancellation evidence before intervening. |
| `automation.reconciliation_failed_hour`  | Recent terminal failures of payment reconciliation. Follow the scheduled dispatch and run by job link and verify each affected order separately. A run can process other orders successfully before failing.                |

Keep stock reserved when the provider outcome is uncertain. Follow [payment support](STRIPE_SETUP.md#buyer-cancellation-and-support). Never create a replacement charge, edit a ledger or clear a claim to silence a signal.

## Investigate an order email

- `delivery_failed`, `delivery_suspended` and `delivery_exhausted` count unsent order confirmations and status messages. Exhaustion requires three leases and no active lease. Check sender authorization, provider receipts and the retry history.
- `delivery_expired` counts pending leases at least five minutes old. `delivery_active` counts younger ones. Verify provider acceptance before considering another attempt.
- `dispatch_exhausted` includes unsent events due after three dispatches, even if a job never reached a worker. An active lease still has time to finish. `dispatch_overdue` counts eligible first events at least two minutes past due. Inspect relay availability and queue connectivity.
- `outbox_pending` excludes sent receipts. `outbox_parked` counts deliberate indefinite pauses. `outbox_sequenced` counts later unsent events on the same order. Investigate the earliest event first.
- `email.retention_limit` warns when retained failures reach the configured email limit. Preserve evidence before the next failure can evict an older job. Follow the [hold and recovery procedure](PORTAINER_DEPLOYMENT.md#order-email-holds). Leave intentional holds in place.

## Inspect the queues

The [queue reader](../packages/infrastructure/src/queue/queue-health.ts) targets BullMQ 6 on standalone Redis 7. It uses `EVAL_RO` and reads queue metadata and selected job fields. A missing queue, unsupported command or access error produces an unavailable source. It never requests job payloads or failure text.

- `waiting` includes paused, prioritized and waiting-for-children jobs. `active`, `delayed` and `retries` show current work. A retry has a previous counted attempt. A future delay alone is expected.
- If a sampled delayed entry lacks its job record or a valid creation timestamp, the affected queue reports unavailable and the check returns `unknown`. The check leaves the entry untouched. Preserve the queue and investigate before replaying any work.
- `paused` reports queue pause state. `overdue` counts jobs at least five minutes past creation for waiting work, processing start for active jobs or due time for delayed jobs. These are investigation thresholds. Check [worker readiness](PORTAINER_DEPLOYMENT.md#health-diagnostics) and queue progress across samples.
- `failed_hour` counts failures still retained from the last hour. `failed_retained` includes older history. Neither measures every failure ever seen.
- Per-job inspection is capped at 100 jobs per state and the newest 100 recent failures per queue. If `truncated` is set, retry, overdue and reconciliation failure counts are lower bounds. Queue sizes and failure totals remain exact for that snapshot.

## Connect an existing monitor

Start with one sample every five minutes from a trusted host scheduler. Measure query cost before increasing frequency. Use the default JSON and process exit status for a command monitor. For an existing Prometheus textfile collector, set `WORKER_CONTAINER` to the verified worker container ID, `METRICS_DIR` to a private collector directory and `METRICS_GROUP` to its restricted reader group. Run the following with a single writer. Give the collector group read access without write privileges. Keep Docker access with the operator.

```sh
set -eu
umask 077
sample=$(mktemp "${METRICS_DIR:?}/.operations.XXXXXX")
trap 'rm -f "$sample"' EXIT
rc=0
docker exec "${WORKER_CONTAINER:?}" node dist/operations.js --prometheus >"$sample" || rc=$?
grep -q '^ecomsaas_operations_timestamp_seconds [0-9][0-9]*$' "$sample" || exit 2
chgrp "${METRICS_GROUP:?}" "$sample"
chmod 0640 "$sample"
mv -f "$sample" "$METRICS_DIR/ecomsaas_operations.prom"
exit "$rc"
```

Refresh the container ID after a release. Replace the metrics file atomically, including reports that mark a source unavailable. Monitor missing or stale samples independently so a stopped scheduler cannot leave a healthy result visible indefinitely. The following PromQL expressions assume a single target and a five-minute schedule.

```promql
absent(ecomsaas_operations_timestamp_seconds) or (time() - ecomsaas_operations_timestamp_seconds > 900)
ecomsaas_operations_available == 0
ecomsaas_operations_attention == 1
```

Prioritize changes and persistent problems over a single transient count. A successful snapshot does not prove inbox delivery or scheduler liveness. No collector, account, alert destination or scheduled job is installed by the release. Before enabling exports, review access, cost and retention. Rehearse alerts with disposable data.
