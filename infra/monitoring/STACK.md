# Private monitoring deployment

Monitoring has its own deployment lifecycle. Choose **one** path per environment.
The application stack, worker image and database stay unchanged. The [host collector](README.md)
is the only component here that needs local Docker access. Run it on the worker
host and keep its output private because counts cover all tenants.

| Component    | Standalone Compose project                                       | Existing monitoring                                                       |
| ------------ | ---------------------------------------------------------------- | ------------------------------------------------------------------------- |
| Reader       | Dedicated Node Exporter with only the textfile collector enabled | Reuse a restricted textfile reader or add one for the dedicated directory |
| Prometheus   | One target, one-minute scrape and rule evaluation                | Add the job and rule file to one private evaluator                        |
| Grafana      | Provisioned datasource and dashboard                             | Use a restricted datasource and import the dashboard                      |
| Alertmanager | Receives and groups alerts locally                               | Use an approved route for this job                                        |

## Standalone project

1. Follow [Before enabling](README.md#before-enabling) through the manual collection. Check worker identity against the release receipt and confirm group readability. Use a dedicated numeric reader group, not a privileged group. Verify user namespace mappings on the host.
2. Use Docker Engine 28+ and Compose v2 or later on a trusted Linux host. Use a clean operator shell with the local engine selected. Keep secrets and metrics outside the repository. Supply an independently generated random Grafana bootstrap password on one line with at least 32 printable ASCII characters without spaces, such as 32 random bytes encoded as hex, in a protected file readable by Grafana (container UID 472). A file-backed Compose secret retains host permissions. Restrict the parent directory and verify effective access. Do not reuse application credentials.
3. From the reviewed repository root, replace the examples below with approved absolute paths and a free loopback port. Check for an existing project with the same name first. For hosted use, supply the approved image lock described below. Do not combine this file with any application Compose file. Keep the same project name, lock and variables for subsequent commands.

```sh
export METRICS_DIR=/srv/example/metrics
export METRICS_GID="$(stat -c '%g' "$METRICS_DIR")"
export MONITORING_ADMIN_FILE=/srv/example/secrets/grafana-admin
export MONITORING_GRAFANA_PORT=3301
export MONITORING_LOCK=/srv/example/release/monitoring.images.yml

python3 -I -B scripts/ops/tests/smoke-monitoring.py --check --lock "$MONITORING_LOCK" &&
  docker compose --env-file /dev/null -p ecomsaas-monitoring -f docker-compose.monitoring.yml -f "$MONITORING_LOCK" up -d
```

4. Access Grafana on host loopback via an approved private tunnel. The default port leaves 3300 available for an existing Grafana. The dedicated `ecomsaas_grafana_session` cookie avoids overwriting its login. Browsers share cookies across ports, so use separate hostnames or separate browser profiles for isolation. Sign in as `admin` with the bootstrap password. Changing the file does not rotate the password in an existing Grafana database. Use Grafana's account management for rotation. Grant only authorized operators access. Verify that unauthenticated users cannot read the dashboard.
5. Open **EcomSaaS → EcomSaaS · Operational health**. Check the time, collection success, all three sources and counts against a manual report. After approval, schedule collection every five minutes with a 45-second timeout. Observe several intervals and check load and storage before expanding retention.

Only Grafana publishes a port, bound to IPv4 loopback. Prometheus, the reader and
Alertmanager stay on an internal network. No application network, database credential
or Docker socket is mounted. The three project volumes persist across recreation.
Prometheus targets seven days and 1 GB of retained blocks. Budget additional disk
for the write-ahead log, active data, Grafana, Alertmanager and container logs.
Snapshots and public dashboards are disabled. The console bridge allows outbound
traffic. Enforce any required egress restrictions at the host.

Check headroom before starting on a shared host. Grafana and Prometheus each have
a 0.5 CPU and 512 MiB ceiling. The reader and Alertmanager each have a 0.25 CPU
and 128 MiB ceiling. These are starting limits for one target. During rehearsal,
record peak memory, throttling, restarts, rule delays and impact on other services.
Review the budget before increasing limits or scheduling hosted collection.

### Image lock for hosted use

The base Compose file names development versions. Prepare an image-only override
in a trusted release environment using `docker compose config --lock-image-digests`
with the standalone file and the required variables. Review all four SHA-256
digests against the approved release and target architecture. Keep the reviewed
file outside the checkout, read-only alongside the release receipt. Use only
literal image references in it. Do not regenerate the lock on startup.

The offline check compares the rendered project to the base, rejects missing
pins, changed repositories or other configuration changes, and does not establish
image provenance. Rehearse that exact lock in a disposable environment before
hosted use. Pass `--lock "$MONITORING_LOCK"` to both integration commands below.
Preserve the previous lock for rollback.

## Existing installation

- Inventory reader mounts, target labels, datasource permissions, rules and receivers before editing anything. Back up the affected configuration. If only Grafana is available, first arrange a private Prometheus evaluator and a textfile reader. A log or trace datasource cannot evaluate these queries.
- Before ingesting any data, review every remote-write destination, federated scrape and alert route, including earlier matching and fallback receivers. Exclude `job="ecomsaas-operations"` from unapproved exports, including derived series and alerts. Check snapshot and public sharing permissions. Verify the exclusions with synthetic samples and a test alert before enabling the collector. If isolation cannot be verified, use the standalone project.
- Use only the collector directory, mounted read-only. Adding a mount may recreate a reader. Plan that change separately if the reader serves other workloads. Keep the reader endpoint private. Never attach monitoring to the application network for this purpose.
- Merge the single `ecomsaas-operations` scrape job from [prometheus.yml](prometheus/prometheus.yml), replacing only the target address. Keep the static `instance: ecomsaas-reader` alias, both metric filters and the one-minute interval. Preserve other jobs and global settings. Exclude these metrics from any overlapping general-purpose scrape. Load [operations.rules.yml](operations.rules.yml) once. Use one target per evaluator. Reusing an alias for multiple targets can merge distinct series.
- Add [operations.json](grafana/dashboards/operations.json) using a restricted Prometheus datasource. Its UID is `ecomsaas-prometheus` in the reference project. For another UID, map all panel datasource references in the imported copy. Check for UID and folder conflicts first. A dashboard folder alone does not restrict who can query a datasource.
- Keep existing routes. Match `job="ecomsaas-operations"` in the approved alert routing system. Avoid creating duplicate Grafana evaluations. Validate merged configurations and use the existing reload procedure. Compare target health and routing before and after.

## Alerting and verification

Verify that `up`, current samples, recorded windows and test notifications use the
neutral instance alias. Changing an existing instance label starts new time series
and can resolve and reopen alerts. Old labels remain in retained history.
The alias protects series labels only. Restrict access to target discovery, raw
configuration and datasource APIs. Review external labels, sender URLs and
receiver templates before enabling delivery. Keep complete webhook payloads private.

The [default receiver](alertmanager/alertmanager.yml) groups alerts **without external delivery**.
Inspect the active alerts in Prometheus via Grafana Explore with
`ALERTS{job="ecomsaas-operations",alertstate="firing"}`.
During startup this series may lag the active alert. The smoke test checks
Prometheus active alerts through the Grafana proxy and independently verifies
receipt by Alertmanager.
A real destination requires a separately approved private receiver, connectivity
and secrets outside the checkout. Test firing and resolution with synthetic data.
Supervise the collector and evaluator independently. Follow the [triage guide](README.md#respond-to-alerts)
for missing data, standing warnings and new incidents.

Install the matching recording rules before importing the dashboard. On each
one-minute evaluation, **Clear** requires one successful target, a successful
collection, a worker timestamp between 30 seconds ahead and six minutes old,
all three sources available and no reported findings. **Review** takes priority
when available sources report problems. **Partial** means coverage is incomplete.
**Unknown** means no usable assessment. **Stale** and **Last review** flag retained
readings, including a previously reported finding in the latter case. Source tiles
and count history omit unconfirmed samples. A gap is unknown. The separate
15-minute stale alert and the worker's underlying data remain unchanged.

The [checkout panels](README.md#optional-checkout-measurements) use an independent,
optional trace collector. Unknown tiles and empty plots are expected while it is disabled.
The worker status does not certify checkout coverage.

Run these checks in a disposable development or CI environment with Python 3.12 and Docker.
The first command checks both port configurations, the bootstrap guard and the dashboard contract without starting containers.
The second exercises the rules and isolated firing and resolved webhooks.
The third uses a random Compose project, synthetic metrics, an ephemeral loopback port
and a temporary password to test the actual dashboard, queries and Alertmanager.

```sh
python3 -I -B scripts/ops/tests/smoke-monitoring.py --check
bash scripts/ops/tests/test-monitoring.sh
python3 -I -B scripts/ops/tests/smoke-monitoring.py
```

## Rollback

Stop the dedicated schedule. For a shared installation restore only the added job,
rules, routes and dashboard changes from the backup. Verify other targets and alerts.
For the standalone project use the same environment and run the following command,
which preserves the named volumes.

```sh
docker compose --env-file /dev/null -p ecomsaas-monitoring -f docker-compose.monitoring.yml -f "$MONITORING_LOCK" down
```

Retain monitoring evidence under the approved policy. Leave application data, queues,
notification holds and release configuration untouched. After worker replacement,
verify the receipt and refresh the collector identity before resuming.
