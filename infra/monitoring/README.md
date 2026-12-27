# Private operations monitoring

This optional integration reads the existing [worker report](../../docs/OPERATIONS.md). It needs no application change, new listener, public route or database credential on the host. Nothing installs a schedule or sends alerts on deployment.

The [monitoring stack guide](STACK.md) covers the separate Compose project and reusing existing services. Use the same rules and dashboard in both cases.

## Before enabling

1. Obtain approval for the scheduler, monitoring access, query cost, retention and alert destination. Use one trusted Linux operator with Python 3.12+, a trusted executable path and the local Docker CLI. Docker access is privileged. Keep it away from the reader and dashboard.
2. Create a dedicated absolute directory on a local filesystem under trusted parents. The operator must own it. Set mode `0750` or `2750` and a restricted reader group that the operator can assign. Avoid inherited ACLs. Mount only this directory read-only into an existing private textfile reader. Keep other host metrics out of this job.
3. Supply these variables through a protected scheduler environment. Never source the application environment or pass credentials. Disable remote Docker contexts. Use a reviewed, operator-owned checkout and one writer.

| Variable               | Value                                                                                                         |
| ---------------------- | ------------------------------------------------------------------------------------------------------------- |
| `METRICS_DIR`          | Absolute path to the dedicated directory                                                                      |
| `WORKER_CONTAINER`     | Full running worker container ID, verified against the release                                                |
| `COMPOSE_PROJECT_NAME` | Exact project label of the approved stack                                                                     |
| `WORKER_IMAGE`         | Full immutable worker reference from the release receipt, ending in `/ecomsaas/worker@sha256:` and the digest |

4. From the checkout, run `python3 -I -B scripts/ops/collect_operations.py` once. Verify both files are group-readable only to the intended reader. Compare the timestamp, three availability gauges, attention and counts with a manual sample. After approval start at five-minute intervals with a scheduler timeout of 45 seconds. Measure query cost before increasing frequency.
5. Scrape one private target under job `ecomsaas-operations` every minute using [the reference job](prometheus/prometheus.yml). Keep the neutral `instance` label and both metric filters. Load [the rules](operations.rules.yml) into the private evaluator. Restrict access to aggregate data across tenants. Group by alert name and source, route by severity and send resolved notifications. Keep delivery delays below the five-minute comparison window. Send only reviewed summaries and necessary labels. Check the evaluator and delivery path from an independent watchdog. A stopped evaluator cannot alert on itself.

The collector checks project, service, image, running state and start time around each read. It validates the complete metric set for each available source. Exit zero means a valid report was written, including worker exits 1 and 2 with valid findings or unavailable sources. Missing counts remain absent. A failed read returns nonzero and preserves the previous snapshot. A separate collection success gauge drops to zero when writable. The two files are individually atomic. On a lock or filesystem error check scheduler exit status and sample age independently.

## Respond to alerts

| Signal                                                    | Action                                                                                                                                                                                                                                                                           |
| --------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Missing target or series, failed collection or stale time | Check the private scrape, scheduler exit, directory permissions, release identity and clocks. Samples at least 15 minutes old or over 30 seconds ahead require investigation. Never refresh a timestamp by hand.                                                                 |
| Unavailable source                                        | Check migration access or queue connectivity immediately. Verify the last successful sample before attributing an outage to a source. Preserve findings from other sources.                                                                                                      |
| Exceptions or increases                                   | Keep the standing warning visible. Compare aggregate changes with restricted [payment and notification evidence](../../docs/OPERATIONS.md). Investigate new unmatched receipts and terminal reconciliation failures urgently. Preserve stock, held events and provider receipts. |
| Payment review                                            | Pause fulfillment and verify provider evidence. The critical alert remains active while reviews are open. A further increase from a positive baseline signals additional reviews.                                                                                                |
| Failed or stale payments, cancellation claims             | Look for a later success after a decline. Check attached intents, cancellation ownership and reserved stock before acting. A sustained count does not prove the same claim persisted.                                                                                            |
| Expired delivery leases                                   | Check provider acceptance before considering another attempt. Keep uncertain receipts on hold and check queued copies and subsequent events.                                                                                                                                     |
| Impaired queue or limited inspection                      | Confirm consumer and scheduler progress. Check paused queues, overdue events, recent failures, retention and truncation. Preserve failed jobs before considering any intervention.                                                                                               |

Outage and cancellation escalation require ten minutes of continuous evidence. Keep the rule group together at its one-minute cadence. All eleven evaluations, including the endpoints, must observe the condition, a successful scrape and collection, and a worker timestamp no more than six minutes old or 30 seconds ahead. Require at least two timestamp changes spanning at least nine minutes to allow for collection jitter. A failed collection, missed scrape or missing signal breaks the window. The independent collector and stale-sample alerts still apply.

Failed and stale payments and expired leases have separate increase alerts even when attention is already active. Five-minute comparisons can miss changes during gaps and equal-count replacements. An alert can clear when the baseline catches up or a series vanishes. Confirm fresh complete readings and review underlying evidence before closing an incident. No alert authorizes a replay, payment correction or classification of historical data.

## Rehearsal and rollback

Run `bash scripts/ops/tests/test-monitoring.sh` with disposable Docker resources. Promtool evaluates synthetic time series, including missing, stale and recovered samples. The integration test substitutes a synthetic worker at the Docker boundary. The collector writes private files for Node Exporter. Prometheus evaluates the payment review rule at an accelerated cadence and Alertmanager delivers firing and resolved webhooks over isolated loopback. The test requires matching alert fingerprints while a separate exception stays open. The [worker contract tests](../../scripts/ops/tests/operations.test.mjs) verify the real report format and check the retention threshold against the queue policy. Hosted routing and delivery require separate verification.

On replacement or rollback, verify the receipt and refresh the pinned worker identity before resuming. If the worker lacks the command, stop collection and use the prior manual checks. To remove the integration, retire its rules and scrape configuration, stop the schedule and archive only its two files under the approved retention policy. Preserve the application and queue state.

## Optional checkout measurements

After separate approval for restricted log reads, use [collect_checkout.py](../../scripts/ops/collect_checkout.py)
on the same trusted host. No new listener, log destination, Docker socket mount,
application deployment or alert route is required. Leave it disabled unless the
operator may read **all** API and worker stdout. The local Docker CLI streams
unrelated lines too. Keep tracing and command output capture disabled. Only the
aggregate file belongs in the private reader directory.

Before Docker access, the collector sets both core file limits to zero for
itself and its children. On Linux it also makes its own process non-dumpable.
If either protection fails, collection stops. These settings leave the host
unchanged. Verify that any host crash reporter excludes the Docker CLI before
enabling collection. A piped core handler can ignore file limits and the CLI
can become dumpable again when executed.

1. Verify one API and one worker from the same release. Require timestamped, readable Docker logs, compact single-line `commerce.v1` on stdout, synchronized clocks and sufficient local retention. Confirm a known synthetic checkout and reconciliation appear before relying on the dashboard. Replicas and prefixed or sampled logs are unsupported.
2. Use the four variables above plus `API_CONTAINER` (full running ID) and `API_IMAGE` (immutable release reference ending in `/ecomsaas/api@sha256:` and its digest). Verify both identities again on replacement or rollback. Wait for both processes to cover a complete five-minute window.
3. From the reviewed checkout run `python3 -I -B scripts/ops/collect_checkout.py`. Schedule once just after each UTC five-minute boundary, with a 60-second timeout. Serialize with the worker collector. They share a nonblocking directory lock. Monitor both exit codes independently and measure host cost before continuing.
4. Confirm `ecomsaas_operations_checkout_window.prom` is mode `0640`. Compare the closed window against known synthetic observations. Stop this schedule and retire only this file to disable it. Preserve the worker report and its schedule.

The collector uses Docker timestamps in the preceding complete five minutes, including
the start and excluding the end. A retry in the same interval replaces the same
window. A missed interval leaves a gap. The collector reads one service at a
time in chunks of up to 16 KiB, capped at 8 MiB and ten seconds per service.
It retains counts and timings across chunks, plus a bounded unfinished line.
It rejects trace bodies larger than 4 KiB. A failed read, restart, incomplete
window or invalid timed decision returns
nonzero and, when writable, replaces the window with a failure flag. Check age even
after a successful read. A lock failure or unwritable directory can leave an old
file in place. The dashboard requires one healthy target, a successful trace read
and a window end between 30 seconds ahead and six minutes old. Missing optional
data raises no worker alarm.

### Reading checkout panels

- Each point represents one five-minute window repeated between scrapes. Never sum repeated points or average percentiles. Watch sample counts alongside the nearest-rank p50, p95 and p99. No timed observations means no percentile or exception rate.
- Counts cover observed terminal decisions per stage. Checkout, payment create/read, verified webhook handler and reconciliation timings overlap. They cannot be added to obtain end-to-end buyer latency. Inline and scheduled reconciliation runs share one stage.
- The exception rate is thrown errors divided by timed decisions, including exceptions such as lookup misses. A failed payment, a duplicate delivery and a review decision have separate business meanings. Pre-handler webhook rejections have no handler duration and only appear among webhook decisions.
- A zero count means no matching records were observed. Rotation, lost logging, process termination or a changed trace format can hide activity. These measurements cannot prove an idle service, payment success or a load budget. Follow the [private trace guide](../../docs/CHECKOUT_DIAGNOSTICS.md) for individual cases.
