#!/usr/bin/env bash
# Synthetic inputs only. No published ports, Docker socket mounts or external routes.
set -euo pipefail
cd "$(dirname "$0")/../../.."
# Always use a local engine for bind mounts and test only the checked-out rules.
unset DOCKER_CONTEXT DOCKER_TLS_VERIFY DOCKER_CERT_PATH
export DOCKER_HOST=unix:///var/run/docker.sock
isolated=(--rm --read-only --cap-drop ALL --security-opt no-new-privileges
          --tmpfs /tmp:rw,noexec,nosuid,nodev,size=256m,mode=1777)
# Resolve only the image references, using fixture paths and an optional release lock.
compose=(docker compose --env-file /dev/null -p operations-fixture -f docker-compose.monitoring.yml)
if (( $# )); then
  [[ $# == 2 && $1 == --lock && $2 == /* ]] || { echo 'Expected --lock /absolute/path' >&2; exit 2; }
  python3 -I -B scripts/ops/tests/smoke-monitoring.py --check --lock "$2"
  compose+=(-f "$2")
fi
monitoring_image() {
  METRICS_DIR=/metrics METRICS_GID=65534 MONITORING_ADMIN_FILE=/unused \
    "${compose[@]}" config --images "$1"
}
prometheus=$(monitoring_image prometheus)
alertmanager=$(monitoring_image alertmanager)
reader=$(monitoring_image reader)
promtool() {
  docker run "${isolated[@]}" --network none -v "$PWD/infra/monitoring:/rules:ro" \
    -w /rules --entrypoint /bin/promtool "$prometheus" "$@"
}
promtool check rules operations.rules.yml
promtool test rules operations.rules.test.yml

# All four processes share only the disposable manager's loopback interface.
tmp=$(mktemp -d)
manager=
exporter=
evaluator=
cleanup() {
  for id in "$evaluator" "$exporter" "$manager"; do
    if [[ -n "$id" ]]; then docker rm -f "$id" >/dev/null || true; fi
  done
  rm -rf -- "$tmp"
}
trap cleanup EXIT
mkdir -m 0750 "$tmp/metrics"
cat >"$tmp/alertmanager.yml" <<'YAML'
route:
  receiver: fixture
  group_wait: 1s
  group_interval: 1s
  repeat_interval: 1h
receivers:
  - name: fixture
    webhook_configs:
      - url: http://127.0.0.1:9080/
        send_resolved: true
YAML
cat >"$tmp/prometheus.yml" <<'YAML'
global:
  scrape_interval: 1s
  scrape_timeout: 1s
rule_files: [/operations.rules.yml]
YAML
# Exercise the same target labels and filters as the standalone project.
sed -n '/^scrape_configs:$/,/^alerting:$/{
  /^alerting:$/d
  s/reader:9100/127.0.0.1:9100/
  s/scrape_interval: 1m/scrape_interval: 1s/
  p
}' infra/monitoring/prometheus/prometheus.yml >>"$tmp/prometheus.yml"
cat >>"$tmp/prometheus.yml" <<'YAML'
alerting:
  alertmanagers:
    - static_configs:
        - targets: ['127.0.0.1:9093']
  alert_relabel_configs:
    - source_labels: [alertname]
      action: keep
      regex: OperationsPaymentReview
YAML
# Speed up evaluation of the immediate alert. Promtool tests the real cadence above.
sed 's/^    interval: 1m$/    interval: 1s/' infra/monitoring/operations.rules.yml >"$tmp/rules.yml"
chmod 644 "$tmp"/*.yml
manager=$(docker run -d "${isolated[@]}" --network none \
  -v "$tmp/alertmanager.yml:/fixture.yml:ro" "$alertmanager" --config.file=/fixture.yml \
  --cluster.listen-address= --storage.path=/tmp/data --web.listen-address=127.0.0.1:9093)
local_net=(--network "container:$manager")
operator="$(id -u):$(id -g)"
exporter=$(docker run -d "${isolated[@]}" "${local_net[@]}" --user "$operator" \
  -v "$tmp/metrics:/metrics:ro" "$reader" --web.listen-address=127.0.0.1:9100 \
  --collector.disable-defaults --collector.textfile --collector.textfile.directory=/metrics)
evaluator=$(docker run -d "${isolated[@]}" "${local_net[@]}" \
  -v "$tmp/prometheus.yml:/fixture.yml:ro" -v "$tmp/rules.yml:/operations.rules.yml:ro" \
  "$prometheus" --config.file=/fixture.yml --storage.tsdb.path=/tmp/data \
  --web.listen-address=127.0.0.1:9090 --rules.alert.resend-delay=2s)
docker run "${isolated[@]}" "${local_net[@]}" --user "$operator" \
  -v "$tmp/metrics:/metrics" \
  -v "$PWD/scripts/ops/collect_operations.py:/ops/collect_operations.py:ro" \
  -v "$PWD/scripts/ops/tests/test_collect_operations.py:/ops/tests/test_collect_operations.py:ro" \
  -v "$PWD/scripts/ops/tests/fixtures/alert_receiver.py:/ops/tests/fixtures/alert_receiver.py:ro" \
  python:3.12-alpine python -I -B /ops/tests/fixtures/alert_receiver.py
