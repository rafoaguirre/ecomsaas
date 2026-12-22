#!/usr/bin/env bash
# Run the production listener shell with a fake Stripe executable and no outbound route.
set -euo pipefail
cd "$(dirname "$0")/../../.."
project="listener-fixture-$(openssl rand -hex 8)"
fixture="$(mktemp -d)"
digest="sha256:$(openssl rand -hex 32)"
export API_DIGEST="$digest" WORKER_DIGEST="$digest" VENDOR_DIGEST="$digest" STOREFRONT_DIGEST="$digest"
export REGISTRY=registry.example.test ECOMSAAS_IMAGE_TAG=fixture REDIS_PASSWORD=fixture
export SUPABASE_URL=https://db.example.test SUPABASE_ANON_KEY=fixture SUPABASE_SERVICE_ROLE_KEY=fixture
export STRIPE_SECRET_KEY=sk_test_fixture STRIPE_PUBLISHABLE_KEY=pk_test_fixture
export STOREFRONT_URL=https://shop.example.test VENDOR_URL=https://vendor.example.test
cat > "$fixture/stripe" <<'FAKE'
#!/bin/sh
set -eu
if [ "$*" = "listen --skip-update --print-secret" ]; then
    case "$STRIPE_API_KEY" in
        sk_test_denied) echo secret-error >&2; exit 1 ;;
        sk_test_invalid) echo invalid-response ;;
        sk_test_rotated) echo whsec_rotated ;;
        *) echo whsec_fixture ;;
    esac
    exit 0
fi
test "$*" = "listen --skip-update --color off --events payment_intent.succeeded,payment_intent.payment_failed --forward-to http://api:3000/api/v1/webhooks/stripe"
case "$STRIPE_API_KEY" in
    sk_test_mismatch) echo 'Ready! signing secret whsec_wrong'; exit 1 ;;
    sk_test_rotated) echo 'Ready! signing secret whsec_rotated' ;;
    *) echo 'Ready! signing secret whsec_fixture (^C to quit)' ;;
esac
echo '<--  [200] POST private-url'
echo 'Failed to POST private-url' >&2
sleep 90
FAKE
chmod 755 "$fixture/stripe"
cat > "$fixture/isolated.yml" <<EOF
services:
  stripe:
    volumes:
      - $fixture/stripe:/bin/stripe:ro
  reader:
    image: $(awk '/image: stripe\/stripe-cli/ {print $2}' docker-compose.portainer.yml)
    user: '1000:1000'
    network_mode: none
    volumes: ['signing:/run/stripe:ro']
    entrypoint: [/bin/sh, -ec]
networks:
  payments:
    internal: true
EOF
compose=(docker compose --env-file /dev/null -p "$project" -f docker-compose.portainer.yml -f "$fixture/isolated.yml")
cleanup() {
  "${compose[@]}" down --volumes >/dev/null
  rm -f "$fixture/stripe" "$fixture/isolated.yml"
  rmdir "$fixture"
}
trap cleanup EXIT
for key in sk_live_invalid sk_test_denied sk_test_invalid sk_test_mismatch; do
  if output="$(STRIPE_SECRET_KEY="$key" "${compose[@]}" run --rm --no-deps -T stripe 2>&1)"; then exit 1; fi
  if grep -Eq 'Test listener ready|secret-error|whsec_|invalid-response|sk_test_|private-url' <<<"$output"; then exit 1; fi
done
for key in fixture rotated; do
  export STRIPE_SECRET_KEY="sk_test_$key"
  "${compose[@]}" up -d --no-deps --wait --wait-timeout 30 stripe
  "${compose[@]}" run --rm --no-deps -T reader 'test "$(cat /run/stripe/signing)" = "$1" && ! touch /run/stripe/forbidden 2>/dev/null' check "whsec_$key"
  output="$("${compose[@]}" logs --no-log-prefix stripe)"
  for expected in 'Test listener ready' 'API accepted event' 'Check test listener and API delivery'; do
    grep -q "$expected" <<<"$output"
  done
  if grep -Eq 'whsec_|sk_test_|private-url' <<<"$output"; then exit 1; fi
done
