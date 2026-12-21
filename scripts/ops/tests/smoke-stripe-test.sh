#!/usr/bin/env bash
# Run the actual Compose entrypoint with a fake CLI and no route to Stripe.
set -euo pipefail
cd "$(dirname "$0")/../../.."
fixture="$(mktemp -d)"
export STRIPE_TEST_DIR="$fixture"
STRIPE_FILE_UID="$(id -u)"
ECOMSAAS_API_NETWORK="listener-fixture-$(openssl rand -hex 8)"
export STRIPE_FILE_UID ECOMSAAS_API_NETWORK
docker network create --internal "$ECOMSAAS_API_NETWORK" >/dev/null
trap 'docker network rm "$ECOMSAAS_API_NETWORK" >/dev/null; rm -f "$fixture"/{api.key,signing.key,stripe}; rmdir "$fixture"' EXIT
umask 077
cat > "$fixture/stripe" <<'FAKE'
#!/bin/sh
set -eu
test "$STRIPE_API_KEY" = sk_test_fixture
if [ "$*" = "listen --skip-update --print-secret" ]; then
    echo whsec_fixture
    exit 0
fi
test "$*" = "listen --skip-update --color off --events payment_intent.succeeded,payment_intent.payment_failed --forward-to http://api:3000/api/v1/webhooks/stripe"
echo 'Ready! signing secret whsec_fixture'
echo '<--  [200] POST private-url'
echo 'Failed to POST private-url' >&2
FAKE
chmod 700 "$fixture/stripe"
listener() {
    docker compose --env-file /dev/null -p "$ECOMSAAS_API_NETWORK" -f docker-compose.stripe-test.yml \
        run --rm --no-deps -T -v "$fixture/stripe:/bin/stripe:ro" listener
}
echo sk_live_invalid > "$fixture/api.key"
echo whsec_wrong > "$fixture/signing.key"
if output="$(listener)"; then exit 1; fi
test "$output" = 'Expected a Stripe test key'
echo sk_test_fixture > "$fixture/api.key"
if output="$(listener)"; then exit 1; fi
test "$output" = 'Test signing secret mismatch'
echo whsec_fixture > "$fixture/signing.key"
output="$(listener 2>&1)"
grep -qx 'Test listener ready' <<<"$output"
grep -qx 'API accepted event' <<<"$output"
grep -qx 'Check test listener and API delivery' <<<"$output"
if grep -Eq 'whsec_|sk_test_|private-url' <<<"$output"; then exit 1; fi
