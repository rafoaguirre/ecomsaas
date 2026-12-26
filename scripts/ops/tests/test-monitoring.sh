#!/usr/bin/env bash
# Only synthetic inputs. No published ports, Docker socket mounts or external routes.
set -euo pipefail
cd "$(dirname "$0")/../../.."
# Promtool creates a temporary time-series database for each scenario.
isolated=(--rm --read-only --cap-drop ALL --security-opt no-new-privileges
          --tmpfs /tmp:rw,noexec,nosuid,nodev,size=128m,mode=1777)
promtool() {
  docker run "${isolated[@]}" --network none -v "$PWD/infra/monitoring:/rules:ro" \
    -w /rules --entrypoint /bin/promtool prom/prometheus:v3.5.0 "$@"
}
promtool check rules operations.rules.yml
promtool test rules operations.rules.test.yml

# Test routing independently of rule evaluation. The stub shares only the
# disposable Alertmanager's loopback network and cannot reach a real receiver.
config=$(mktemp)
manager=
cleanup() {
  if [[ -n "$manager" ]]; then docker rm -f "$manager" >/dev/null; fi
  rm -f "$config"
}
trap cleanup EXIT
cat >"$config" <<'YAML'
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
chmod 644 "$config"
manager=$(docker run -d "${isolated[@]}" --network none \
  -v "$config:/fixture.yml:ro" prom/alertmanager:v0.28.1 --config.file=/fixture.yml \
  --cluster.listen-address= --storage.path=/tmp/data --web.listen-address=127.0.0.1:9093)
docker run -i "${isolated[@]}" --network "container:$manager" python:3.12-alpine \
  python -I -B - <scripts/ops/tests/fixtures/alert_receiver.py
