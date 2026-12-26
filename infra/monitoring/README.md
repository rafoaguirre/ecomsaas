# Private operations monitoring

This optional integration reads the existing [worker report](../../docs/OPERATIONS.md). It needs no application change, new listener, public route or database credential on the host. Nothing installs a schedule or sends alerts on deployment.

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
5. Scrape one private target under job `ecomsaas-operations` every minute. Keep only `ecomsaas_operations_.*` from the reader and preserve the source labels. Load [the rules](operations.rules.yml) into the private evaluator. Restrict access to aggregate data across tenants. Route by severity with grouping, deduplication and resolved notifications. Send only reviewed summaries and necessary labels. Check the evaluator and delivery path from an independent watchdog. A stopped evaluator cannot alert on itself.

The collector checks project, service, image, running state and start time around each read. It validates the complete metric set for each available source. Exit zero means a valid report was written, including worker exits 1 and 2 with valid findings or unavailable sources. Missing counts remain absent. A failed read returns nonzero and preserves the previous snapshot. A separate collection success gauge drops to zero when writable. The two files are individually atomic. On a lock or filesystem error check scheduler exit status and sample age independently.

## Respond to alerts

| Signal                                                    | Action                                                                                                                                                                                                                                                                           |
| --------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Missing target or series, failed collection or stale time | Check the private scrape, scheduler exit, directory permissions, release identity and clocks. Samples at least 15 minutes old or over 30 seconds ahead require investigation. Never refresh a timestamp by hand.                                                                 |
| Unavailable source                                        | Check migration access or queue connectivity. Start investigation immediately and escalate after ten minutes. Preserve findings from other sources.                                                                                                                              |
| Exceptions or increases                                   | Keep the standing warning visible. Compare aggregate changes with restricted [payment and notification evidence](../../docs/OPERATIONS.md). Investigate new unmatched receipts and terminal reconciliation failures urgently. Preserve stock, held events and provider receipts. |
| Impaired queue or limited inspection                      | Confirm consumer and scheduler progress. Check paused queues, overdue events, recent failures, retention and truncation. Preserve failed jobs before considering any intervention.                                                                                               |

Five-minute comparisons can miss changes during gaps and equal-count replacements. An alert can clear when the baseline catches up or a series vanishes. Confirm fresh complete readings and review underlying evidence before closing an incident. No alert authorizes a replay, payment correction or classification of historical data.

## Rehearsal and rollback

Run `bash scripts/ops/tests/test-monitoring.sh` with disposable Docker resources. Promtool evaluates synthetic time series, including missing, stale and recovered samples. A separate test posts synthetic firing and resolved alerts to an isolated Alertmanager and checks loopback webhook delivery. Neither test verifies a hosted destination.

On replacement or rollback, verify the receipt and refresh the pinned worker identity before resuming. If the worker lacks the command, stop collection and use the prior manual checks. To remove the integration, retire its rules and scrape configuration, stop the schedule and archive only its two files under the approved retention policy. Preserve the application and queue state.
