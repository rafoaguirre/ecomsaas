#!/usr/bin/env bash
set -euo pipefail

service="${1:?Usage: smoke-image.sh <api|worker> <image>}"
image="${2:?Usage: smoke-image.sh <api|worker> <image>}"

case "$service" in api|worker) ;; *) echo "Unknown service: $service" >&2; exit 2 ;; esac

# Check the final filesystem, including pnpm's virtual store. A filtered
# install can still bring root development tools into the runtime image.
docker run --rm --network none --entrypoint sh "$image" -ec '
  tools=$(find /app -path "*/node_modules/.bin/supabase" \
    -o -path "*/node_modules/supabase" \
    -o -path "*/node_modules/@supabase/cli-*" \
    -o -path "*/node_modules/.pnpm/supabase@*" \
    -o -path "*/node_modules/.pnpm/@supabase+cli-*")
  if [ -n "$tools" ]; then
    echo "Supabase CLI found in runtime image" >&2
    exit 1
  fi
'

# Exercise the image's default command. All credentials below are synthetic,
# and an internal Docker network prevents calls to external services.
name="ecomsaas-smoke-${service}-$$-${RANDOM}"
network="${name}-net"
redis="${name}-redis"
probe="${name}-probe"
fixtures="$(mktemp -d)"
cleanup() {
  docker rm -f "$name" "$redis" "$probe" >/dev/null 2>&1 || true
  docker network rm "$network" >/dev/null 2>&1 || true
  rm -rf "$fixtures"
}
trap cleanup EXIT

docker image inspect redis:7-alpine >/dev/null 2>&1 || docker pull redis:7-alpine >/dev/null
docker network create --internal "$network" >/dev/null
docker run -d --name "$redis" --network "$network" redis:7-alpine \
  redis-server --maxmemory-policy noeviction --requirepass smoke-fixture >/dev/null
for attempt in {1..30}; do
  if docker exec -e REDISCLI_AUTH=smoke-fixture "$redis" redis-cli ping >/dev/null 2>&1; then break; fi
  sleep 1
done
docker exec -e REDISCLI_AUTH=smoke-fixture "$redis" redis-cli ping >/dev/null

if [ "$service" = api ]; then
  # Only the release readiness RPC is available. /health must still report
  # degraded database access because this fixture has no application tables.
  docker run -d --name "$probe" --network "$network" --entrypoint node "$image" -e '
    require("node:http").createServer((req, res) => {
      const ok = req.method === "POST" && req.url === "/rest/v1/rpc/backend_ready_20261226";
      res.writeHead(ok ? 200 : 403, { "content-type": "application/json" });
      res.end(ok ? "true" : "{}");
    }).listen(54321, "0.0.0.0");
  ' >/dev/null
  printf 'CORS_ORIGIN=https://base.example\n' > "$fixtures/.env"
  printf 'CORS_ORIGIN=https://local.example\n' > "$fixtures/.env.local"
  # The non-root image must be able to read these synthetic fixtures even
  # when the operator runs with a private umask. The temp directory is 0700.
  chmod 0644 "$fixtures/.env" "$fixtures/.env.local"
  docker run -d --name "$name" --network "$network" \
    --mount "type=bind,src=$fixtures/.env,dst=/app/backends/api/.env,readonly" \
    --mount "type=bind,src=$fixtures/.env.local,dst=/app/backends/api/.env.local,readonly" \
    -e SECRETS_PROVIDER=env -e REDIS_HOST="$redis" -e REDIS_PORT=6379 -e REDIS_PASSWORD=smoke-fixture \
    -e BULL_BOARD_PASSWORD=smoke-fixture \
    -e SUPABASE_URL="http://$probe:54321" -e SUPABASE_ANON_KEY=smoke-fixture \
    -e SUPABASE_SERVICE_ROLE_KEY=smoke-fixture -e SUPABASE_JWT_MODE=hs256 -e SUPABASE_JWT_SECRET=smoke-fixture \
    -e STRIPE_SECRET_KEY=sk_test_smoke_fixture -e STRIPE_WEBHOOK_SECRET=smoke-fixture \
    "$image" >/dev/null
  for attempt in {1..30}; do
    if docker exec "$name" node -e '
      (async () => {
        const response = await fetch("http://127.0.0.1:3000/health", {
          headers: { Origin: "https://local.example" },
        });
        const body = await response.json();
        if (response.status !== 200 || body.checks.redis !== "ok" ||
            body.checks.database !== "degraded" ||
            response.headers.get("access-control-allow-origin") !== "https://local.example") {
          throw new Error("Unexpected health or local environment override");
        }
      })().catch(() => process.exit(1));
    ' >/dev/null 2>&1; then
      echo "API default command served HTTP, connected to Redis, and applied .env.local"
      docker exec -i "$name" node --input-type=module < "$(dirname "${BASH_SOURCE[0]}")/fixtures/queue-smoke.mjs"
      exit 0
    fi
    if [ "$(docker inspect --format '{{.State.Running}}' "$name")" != true ]; then break; fi
    sleep 1
  done
else
  fixture_source="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/fixtures/worker-smoke.mjs"
  docker run -d --name "$probe" --network "$network" \
    --mount "type=bind,src=$fixture_source,dst=/app/backends/worker/smoke-fixture.mjs,readonly" \
    -e REDIS_HOST="$redis" -e REDIS_PASSWORD=smoke-fixture --entrypoint node "$image" smoke-fixture.mjs server >/dev/null
  for attempt in {1..30}; do
    if docker exec "$probe" node -e 'fetch("http://127.0.0.1:54321/probe/status").catch(() => process.exit(1))' >/dev/null 2>&1; then break; fi
    sleep 1
  done
  docker run -d --name "$name" --network "$network" \
    -e SECRETS_PROVIDER=env -e REDIS_HOST="$redis" -e REDIS_PORT=6379 -e REDIS_PASSWORD=smoke-fixture \
    -e WORKER_MODE=consumer -e QUEUE_NAME=smoke-automation -e EMAIL_QUEUE_NAME=smoke-email \
    -e SUPABASE_URL="http://$probe:54321" -e SUPABASE_SERVICE_ROLE_KEY=smoke-fixture \
    -e STRIPE_SECRET_KEY=sk_test_smoke_fixture "$image" >/dev/null
  # The fixture survives the worker restart, as the database and Redis do in a
  # rollout. A busy notification must remain delayed and resume without an API.
  if docker exec "$probe" node smoke-fixture.mjs submit &&
     docker restart "$name" >/dev/null &&
     docker exec "$probe" node smoke-fixture.mjs verify; then
    docker exec -i "$probe" node --input-type=module < "$(dirname "${BASH_SOURCE[0]}")/fixtures/operations-smoke.mjs"
    exit 0
  fi
fi

docker logs "$name" >&2
echo "Container startup smoke failed for $service" >&2
exit 1
