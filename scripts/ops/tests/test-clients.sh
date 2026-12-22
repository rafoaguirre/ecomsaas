#!/usr/bin/env bash
# Run from the repository root. All Docker commands and HTTP responses are fake.
set -euo pipefail
script="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/build-clients.sh"
export NEXT_PUBLIC_API_URL=https://api.example.test NEXT_PUBLIC_SUPABASE_URL=https://db.example.test
export STOREFRONT_URL=https://shop.example.test VENDOR_URL=https://vendor.example.test
export STOREFRONT_IMAGE_ORIGINS=https://runtime-only.example.test
export STOREFRONT_PRIVATE_ORIGIN=https://private.example.test:4101 VENDOR_PRIVATE_ORIGIN=https://private.example.test:4102
export WEB_PRIVATE_ORIGIN="$STOREFRONT_PRIVATE_ORIGIN"
export NEXT_PUBLIC_SUPABASE_ANON_KEY=sb_publishable_fixture NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY=pk_test_fixture
export SUPABASE_SERVICE_ROLE_KEY=private-fixture STRIPE_SECRET_KEY=private-fixture PORTAINER_API_KEY=private-fixture
export TURNSTILE_SECRET_KEY=private-fixture TURNSTILE_SITE_KEY=public-fixture PORTFOLIO_INTERNAL_KEY=private-fixture
export CF_ACCESS_TEAM_URL=https://fixture.cloudflareaccess.com PUBLIC_STOREFRONT_ORIGIN=https://demo.example.test
export BUILDX_BUILDER=unexpected DOCKER_BUILDKIT=0

run_fixture() {
  bash -s -- "$script" "$@" <<'STUB'
set -euo pipefail
exec 3>&1
docker() {
  case "$1" in
    build)
      [[ -z "${STOREFRONT_PRIVATE_ORIGIN-}${VENDOR_PRIVATE_ORIGIN-}${WEB_PRIVATE_ORIGIN-}" ]] || exit 34
      [[ -z "${TURNSTILE_SECRET_KEY-}${TURNSTILE_SITE_KEY-}${PORTFOLIO_INTERNAL_KEY-}${CF_ACCESS_TEAM_URL-}${PUBLIC_STOREFRONT_ORIGIN-}" ]] || exit 33
      [[ -z "${SUPABASE_SERVICE_ROLE_KEY-}${STRIPE_SECRET_KEY-}${PORTAINER_API_KEY-}" ]] || exit 21
      [[ "$*" != *private-fixture* && "$*" != *SERVICE_ROLE* && "$*" != *STRIPE_SECRET* ]] || exit 22
      [[ "$BUILDX_BUILDER" == default && "$DOCKER_BUILDKIT" == 1 ]] || exit 28
      [[ "$*" == *"-f infra/docker/clients.Dockerfile "* && "$*" == *"--load --platform linux/amd64 "* ]] || exit 29
      [[ "$*" != *NEXT_PUBLIC* && "$*" != *WEB_* && "$*" != *CLIENT_PORT* ]] || exit 30
      [[ -z "${STOREFRONT_IMAGE_ORIGINS-}" && "$*" != *IMAGE_ORIGINS* ]] || exit 32
      [[ -z "${NEXT_PUBLIC_SUPABASE_ANON_KEY-}${STOREFRONT_URL-}${NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY-}" ]] || exit 31
      if [[ "$*" == *CLIENT=storefront* ]]; then
        [[ "$*" == *"CLIENT=storefront "* && "$*" == *"storefront:fixture-pair ." ]] || exit 24
        echo 'build storefront' >&3
      else
        [[ "$*" == *"CLIENT=vendor "* && "$*" == *"vendor:fixture-pair ." ]] || exit 25
        echo 'build vendor' >&3
      fi ;;
    run)
      [[ "$*" == *"--network none"* && "$*" == *"--pull=never"* ]] || exit 26
      echo "fixture-container" ;;
    exec)
      echo "smoke $6" >&3
      node -e '
        const [ , fixturePort, title, fixtureSite, fixtureSuffix ] = process.argv;
        global.fetch = async url => {
          const path = new URL(url).pathname;
          if (path.startsWith("/auth/")) {
            return Response.redirect(fixtureSite + "/email-error?flow=" + (path === "/auth/confirm" ? "recovery" : "signup"), 303);
          }
          if (path === "/login") {
            const origin = "https://images-" + fixtureSuffix + ".example.test";
            return new Response(title + (fixturePort === "3001" ? origin + fixtureSite + "sb_publishable_" + fixtureSuffix + "pk_test_" + fixtureSuffix : "") + "<input name=\"email\"><script src=\"/_next/static/main.js\"></script>", {
              headers: { "content-security-policy": "img-src \x27self\x27 " + origin }
            });
          }
          if (path === "/_next/image") {
            const src = new URL(url).searchParams.get("url");
            return new Response("", { status: src.startsWith("/catalog/") ? 200 : 400 });
          }
          return new Response("", { status: path === "/_next/static/main.js" && process.env.FAIL_PORT !== fixturePort ? 200 : 404 });
        };
      '"$5" "$6" "$7" "$8" "$9" ;;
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
[[ "$(echo "$result" | grep -E '^(build|smoke|cleanup|push) ')" == 'build storefront
smoke 3001
cleanup fixture-container
smoke 3001
cleanup fixture-container
build vendor
smoke 3002
cleanup fixture-container
smoke 3002
cleanup fixture-container
push registry.example.test:5000/ecomsaas/storefront:fixture-pair
push registry.example.test:5000/ecomsaas/vendor:fixture-pair' ]]
if result="$(FAIL_PORT=3002 run_fixture 2>&1)"; then exit 1; fi
[[ "$result" == *'missing Next.js assets'* && "$result" != *'push '* ]]
[[ "$(echo "$result" | grep -c '^cleanup ')" == 3 ]]

echo 'Client release stub checks passed'
