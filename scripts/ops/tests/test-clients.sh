#!/usr/bin/env bash
# Run from the repository root. All Docker commands and HTTP responses are fake.
set -euo pipefail
script="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/build-clients.sh"
export NEXT_PUBLIC_API_URL=https://api.example.test NEXT_PUBLIC_SUPABASE_URL=https://db.example.test
export STOREFRONT_URL=https://shop.example.test VENDOR_URL=https://vendor.example.test
export NEXT_PUBLIC_SUPABASE_ANON_KEY=sb_publishable_fixture NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY=pk_test_fixture
export SUPABASE_SERVICE_ROLE_KEY=private-fixture STRIPE_SECRET_KEY=private-fixture PORTAINER_API_KEY=private-fixture
export BUILDX_BUILDER=unexpected DOCKER_BUILDKIT=0

run_fixture() {
  bash -s -- "$script" "$@" <<'STUB'
set -euo pipefail
exec 3>&1
docker() {
  case "$1" in
    build)
      [[ -z "${SUPABASE_SERVICE_ROLE_KEY-}${STRIPE_SECRET_KEY-}${PORTAINER_API_KEY-}" ]] || exit 21
      [[ "$*" != *private-fixture* && "$*" != *SERVICE_ROLE* && "$*" != *STRIPE_SECRET* ]] || exit 22
      [[ "$BUILDX_BUILDER" == default && "$DOCKER_BUILDKIT" == 1 ]] || exit 28
      [[ "$*" == *"-f infra/docker/clients.Dockerfile "* && "$*" == *"--load --platform linux/amd64 "* ]] || exit 29
      for key in NEXT_PUBLIC_API_URL NEXT_PUBLIC_SUPABASE_URL NEXT_PUBLIC_SUPABASE_ANON_KEY NEXT_PUBLIC_SITE_URL; do
        [[ "$*" == *"--build-arg $key "* && "$*" != *"${!key}"* ]] || exit 30
      done
      if [[ "$*" == *CLIENT=storefront* ]]; then
        [[ "$NEXT_PUBLIC_SITE_URL" == "$STOREFRONT_URL" && "$NEXT_PUBLIC_VENDOR_URL" == "$VENDOR_URL" ]] || exit 23
        [[ "$*" == *"--build-arg NEXT_PUBLIC_VENDOR_URL --build-arg NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY "* &&
           "$*" == *"CLIENT_PORT=3001 "* && "$*" == *"storefront:fixture-pair ." ]] || exit 24
      else
        [[ "$NEXT_PUBLIC_STOREFRONT_URL" == "$STOREFRONT_URL" && "$*" == *"--build-arg NEXT_PUBLIC_STOREFRONT_URL "* ]] || exit 31
        [[ "$NEXT_PUBLIC_SITE_URL" == "$VENDOR_URL" && "$*" != *STRIPE* && "$*" != *NEXT_PUBLIC_VENDOR_URL* &&
           "$*" == *"CLIENT=vendor --build-arg CLIENT_PORT=3002 "* && "$*" == *"vendor:fixture-pair ." ]] || exit 25
      fi
      echo "build $NEXT_PUBLIC_SITE_URL" >&3 ;;
    run)
      [[ "$*" == *"--network none"* && "$*" == *"--pull=never"* ]] || exit 26
      echo "fixture-container" ;;
    exec)
      echo "smoke $6" >&3
      node -e '
        const [ , fixturePort, title, fixtureSite ] = process.argv;
        global.fetch = async url => {
          const path = new URL(url).pathname;
          if (path.startsWith("/auth/")) {
            return Response.redirect(fixtureSite + "/email-error?flow=" + (path === "/auth/confirm" ? "recovery" : "signup"), 303);
          }
          if (path === "/login") {
            return new Response(title + "<input name=\"email\"><script src=\"/_next/static/main.js\"></script>");
          }
          return new Response("", { status: path === "/_next/static/main.js" && process.env.FAIL_PORT !== fixturePort ? 200 : 404 });
        };
      '"$5" "$6" "$7" "$8" ;;
    rm) echo "cleanup $3" >&3 ;;
    push) echo "push $2" >&3 ;;
    *) exit 27 ;;
  esac
}
script=$1
shift
source "$script" "$@" registry.example.test:5000 fixture-pair linux/amd64
STUB
}

result="$(run_fixture --validate-only)"
[[ "$result" == "Client build inputs validated" ]]
result="$(run_fixture --no-push)"
[[ "$result" == *'smoke 3001'* && "$result" == *'smoke 3002'* && "$result" != *'push '* ]]
result="$(run_fixture)"
[[ "$(echo "$result" | grep -E '^(build|smoke|cleanup|push) ')" == 'build https://shop.example.test
smoke 3001
cleanup fixture-container
build https://vendor.example.test
smoke 3002
cleanup fixture-container
push registry.example.test:5000/ecomsaas/storefront:fixture-pair
push registry.example.test:5000/ecomsaas/vendor:fixture-pair' ]]
if result="$(FAIL_PORT=3002 run_fixture 2>&1)"; then exit 1; fi
[[ "$result" == *'missing Next.js assets'* && "$result" != *'push '* ]]
[[ "$(echo "$result" | grep -c '^cleanup ')" == 2 ]]

legacy_fixture() {
  python3 - "$1" <<'PY'
import base64, json, sys
parts = (b'{"alg":"HS256"}', json.dumps({"role": sys.argv[1]}).encode(), bytes(32))
print(".".join(base64.urlsafe_b64encode(part).rstrip(b"=").decode() for part in parts))
PY
}

result="$(NEXT_PUBLIC_SUPABASE_ANON_KEY="$(legacy_fixture anon)" run_fixture --validate-only)"
[[ "$result" == "Client build inputs validated" ]]

reject() {
  local field="$1" value="$2" result
  if result="$(export "$field=$value"; run_fixture --validate-only 2>&1)"; then
    echo "Expected rejection for $field" >&2
    exit 1
  fi
  [[ "$result" == *"$field"* && "$result" != *"$value"* && "$result" != *'build '* ]]
}

for unsafe in sb_secret_fixture private-fixture broken.jwt.fixture "$(legacy_fixture service_role)"; do
  reject NEXT_PUBLIC_SUPABASE_ANON_KEY "$unsafe"
done
for unsafe in pk_live_fixture sk_test_fixture; do
  reject NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY "$unsafe"
done
for field in NEXT_PUBLIC_API_URL NEXT_PUBLIC_SUPABASE_URL STOREFRONT_URL VENDOR_URL; do
  reject "$field" http://site.example.test
done
for unsafe in 'user:fixture@site.example.test' 'site.example.test/' 'site.example.test/path' \
              'site.example.test?query' 'site.example.test#fragment' 'site.example.test:65536' \
              'localhost' 'site.localhost' 'site.local' 'site.internal' '127.0.0.1' '127.1' \
              '0x7f000001' '10.0.0.1' '169.254.0.1' '[::1]' '[::ffff:127.0.0.1]'; do
  reject NEXT_PUBLIC_API_URL "https://$unsafe"
done
# The publishing entry point must stop before Docker on the same bad input.
if result="$(NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY=pk_live_fixture run_fixture 2>&1)"; then exit 1; fi
[[ "$result" == *'Stripe test publishable key'* && "$result" != *'build '* ]]
echo 'Client release stub checks passed'
