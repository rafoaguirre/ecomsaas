#!/usr/bin/env bash
# Run from the pinned ecomsaas archive after both backend images have passed.
set -euo pipefail
mode=publish
case "${1-}" in
  --validate-only|--no-push) mode="$1"; shift ;;
esac
if [[ $# -ne 3 ]]; then
  echo "Usage: bash scripts/ops/build-clients.sh [--validate-only|--no-push] REGISTRY PAIR_TAG PLATFORM" >&2
  exit 2
fi
registry="${1:?Missing registry}"
tag="${2:?Missing tag}"
platform="${3:?Missing platform}"
dockerfile=infra/docker/clients.Dockerfile
if [[ ! -f "$dockerfile" || ! -f .dockerignore || ! -f clients/storefront/package.json || ! -f clients/vendor/package.json ]]; then
  echo "Run from the root of the pinned ecomsaas archive with its .dockerignore." >&2
  exit 2
fi

# Deployment settings are never accepted as build arguments.
python3 - "$registry" "$tag" "$platform" <<'PY'
import re, sys
registry, tag, platform = sys.argv[1:]
if (not re.fullmatch(r"[a-z0-9][a-z0-9.-]*(?::[0-9]+)?(?:/[a-z0-9_.-]+)*", registry)
        or not any(c in registry.split("/")[0] for c in ".:")):
    sys.exit("Use a registry hostname with a domain or port and no scheme.")
if not re.fullmatch(r"[\w][\w.-]{0,127}", tag, re.ASCII) or tag == "latest":
    sys.exit("Use the unique backend release tag.")
if platform not in ("linux/amd64", "linux/arm64"):
    sys.exit("Use linux/amd64 or linux/arm64.")

PY

if [[ "$mode" == --validate-only ]]; then
  echo "Client build inputs validated"
  exit 0
fi

unset NEXT_PUBLIC_API_URL NEXT_PUBLIC_SITE_URL NEXT_PUBLIC_VENDOR_URL NEXT_PUBLIC_STOREFRONT_URL
unset NEXT_PUBLIC_SUPABASE_URL NEXT_PUBLIC_SUPABASE_ANON_KEY NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY
unset STOREFRONT_URL VENDOR_URL SUPABASE_URL SUPABASE_ANON_KEY STRIPE_PUBLISHABLE_KEY STOREFRONT_IMAGE_ORIGINS
unset STOREFRONT_PRIVATE_ORIGIN VENDOR_PRIVATE_ORIGIN WEB_PRIVATE_ORIGIN
unset SUPABASE_SERVICE_ROLE_KEY SUPABASE_JWT_SECRET STRIPE_SECRET_KEY STRIPE_WEBHOOK_SECRET
unset CLOUDFLARE_TUNNEL_TOKEN TUNNEL_TOKEN CF_ACCESS_CLIENT_ID CF_ACCESS_CLIENT_SECRET
unset PUBLIC_STOREFRONT_ORIGIN STOREFRONT_MODE CF_ACCESS_TEAM_URL STOREFRONT_ACCESS_AUD VENDOR_ACCESS_AUD
unset TURNSTILE_SITE_KEY TURNSTILE_SECRET_KEY PORTFOLIO_INTERNAL_KEY PORTFOLIO_BROWSE_LIMIT PORTFOLIO_SEARCH_LIMIT PORTFOLIO_CHECKOUT_LIMIT
unset REDIS_PASSWORD RESEND_API_KEY AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY PORTAINER_API_KEY
export DOCKER_BUILDKIT=1 BUILDX_BUILDER=default

smoke_id=""
cleanup_client() {
  if [[ -n "$smoke_id" ]]; then
    docker rm -f "$smoke_id" >/dev/null 2>&1 || true
    smoke_id=""
  fi
}
trap cleanup_client EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

for client in storefront vendor; do
  image="$registry/ecomsaas/$client:$tag"
  if [[ "$client" == storefront ]]; then
    port=3001
    marker="Welcome back to EcomSaaS"
  else
    port=3002
    marker="Vendor Login"
  fi
  echo "Building $client"
  docker build --load --platform "$platform" -f "$dockerfile" \
    --build-arg "CLIENT=$client" -t "$image" .

  # No external network, cookies, host ports or backend credentials. Verify
  # each anonymous login form and one static asset from the standalone server.
  # Exercise the same immutable image twice with different runtime origins.
  for suffix in one two; do
    site="https://$client-$suffix.example.test"
    runtime=(-e PORT="$port" -e WEB_RUNTIME=test -e WEB_SITE_URL="$site" -e WEB_SUPABASE_URL="https://db-$suffix.example.test"
             -e WEB_SUPABASE_ANON_KEY="sb_publishable_$suffix" -e INTERNAL_API_URL=http://api:3000)
    if [[ "$client" == storefront ]]; then
      runtime+=(-e WEB_VENDOR_URL="https://vendor-$suffix.example.test" -e WEB_STRIPE_PUBLISHABLE_KEY="pk_test_$suffix")
      runtime+=(-e STOREFRONT_IMAGE_ORIGINS="https://images-$suffix.example.test")
    else
      runtime+=(-e WEB_STOREFRONT_URL="https://storefront-$suffix.example.test")
    fi
    smoke_id="$(docker run --pull=never --platform "$platform" --network none "${runtime[@]}" -d "$image")"
    docker exec "$smoke_id" node -e '
    const [, port, marker, site, suffix] = process.argv;
    const base = "http://127.0.0.1:" + port;
    const get = path => fetch(base + path, { redirect: "error", signal: AbortSignal.timeout(3000) });
    (async () => {
      for (let i = 0; i < 45; i++) {
        const response = await get("/login").catch(() => null);
        if (!response) {
          await new Promise(resolve => setTimeout(resolve, 1000));
          continue;
        }
        const html = await response.text();
        const asset = html.match(/src="(\/_next\/static\/[^"]+\.js[^"]*)"/);
        if (response.status !== 200 || !html.includes(marker) || !html.includes("name=\"email\"") ||
            html.includes("http://api:3000") ||
            (port === "3001" && !html.includes(site)) ||
            (port === "3001") !== html.includes("sb_publishable_" + suffix) ||
            (port === "3001") !== html.includes("pk_test_" + suffix) ||
            !asset || (await get(asset[1])).status !== 200) {
          throw new Error("Unexpected login form or missing Next.js assets");
        }
        if (port === "3001") {
          const origin = "https://images-" + suffix + ".example.test";
          const policy = response.headers.get("content-security-policy");
          if (policy !== "img-src \x27self\x27 " + origin || !html.includes(origin)) {
            throw new Error("Expected the runtime image policy");
          }
          // Even an approved external source must never trigger a server fetch.
          const optimize = src => get("/_next/image?url=" + encodeURIComponent(src) + "&w=128&q=75");
          if ((await optimize(origin + "/image.webp")).status !== 400 ||
              (await optimize("/login")).status !== 400 ||
              (await optimize("/catalog/atlantic-roasters.webp")).status !== 200) {
            throw new Error("Unexpected image optimizer policy");
          }
        }
        for (const path of ["/auth/confirm", "/auth/callback"]) {
          const result = await fetch(base + path, { redirect: "manual", signal: AbortSignal.timeout(3000) });
          const location = new URL(result.headers.get("location"));
          if (result.status !== 303 || location.origin !== site || location.pathname !== "/email-error" ||
              location.searchParams.get("flow") !== (path === "/auth/confirm" ? "recovery" : "signup")) {
            throw new Error("Wrong public auth redirect");
          }
        }
        return;
      }
      throw new Error("Login page did not respond");
    })().catch(error => { console.error(error.message); process.exit(1); });
  ' "$port" "$marker" "$site" "$suffix"
    cleanup_client
  done
  echo "$client login smoke passed"
done

# Failure of either build or probe must leave both client tags unpublished.
if [[ "$mode" == --no-push ]]; then exit 0; fi
for client in storefront vendor; do
  docker push "$registry/ecomsaas/$client:$tag"
done
