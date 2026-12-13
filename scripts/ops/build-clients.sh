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

# Docker build arguments are public. Reject unknown key types before either
# image is built. Decoding a legacy JWT only checks its role, not its signature.
python3 - "$registry" "$tag" "$platform" <<'PY'
import base64, ipaddress, json, os, re, sys


def public_origin(value):
    # Check syntax only. A build must not query DNS or contact the target.
    match = re.fullmatch(r"https://([a-zA-Z0-9.-]+|\[[a-fA-F0-9:.]+\])(?::([1-9][0-9]{0,4}))?", value)
    if not match or int(match[2] or 443) > 65535:
        return False
    host = match[1].lower()
    try:
        ip = ipaddress.ip_address(host.strip("[]"))
    except ValueError:
        labels = host.split(".")
        return (len(host) <= 253 and len(labels) > 1
                and labels[-1] not in ("localhost", "local", "localdomain", "lan", "internal", "home", "arpa")
                and re.fullmatch(r"[a-z]{2,63}", labels[-1])
                and all(re.fullmatch(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?", label) for label in labels))
    if ip.version == 4 and host.startswith("["):
        return False
    if ip.version == 6 and ip.ipv4_mapped:
        ip = ip.ipv4_mapped
    if ip.version == 6 and ip.is_site_local:
        return False
    return ip.is_global and not ip.is_multicast and not ip.is_reserved


registry, tag, platform = sys.argv[1:]
if (not re.fullmatch(r"[a-z0-9][a-z0-9.-]*(?::[0-9]+)?(?:/[a-z0-9_.-]+)*", registry)
        or not any(c in registry.split("/")[0] for c in ".:")):
    sys.exit("Use a registry hostname with a domain or port and no scheme.")
if not re.fullmatch(r"[\w][\w.-]{0,127}", tag, re.ASCII) or tag == "latest":
    sys.exit("Use the unique backend release tag.")
if platform not in ("linux/amd64", "linux/arm64"):
    sys.exit("Use linux/amd64 or linux/arm64.")
for name in ("NEXT_PUBLIC_API_URL", "NEXT_PUBLIC_SUPABASE_URL", "STOREFRONT_URL", "VENDOR_URL"):
    if not public_origin(os.getenv(name, "")):
        sys.exit(f"Set {name} to a public HTTPS origin without credentials, path, query or fragment.")

key = os.getenv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "")
public = bool(re.fullmatch(r"sb_publishable_[A-Za-z0-9_-]+", key))
if re.fullmatch(r"[\w-]+\.[\w-]+\.[\w-]+", key, re.ASCII):
    try:
        header, payload, signature = (base64.urlsafe_b64decode(part + "=" * (-len(part) % 4))
                                      for part in key.split("."))
        meta, claims = json.loads(header), json.loads(payload)
        public = (isinstance(meta, dict) and meta.get("alg") == "HS256" and len(signature) == 32
                  and isinstance(claims, dict) and claims.get("role") == "anon")
    except (ValueError, UnicodeError):
        public = False
if not public or key == os.getenv("SUPABASE_SERVICE_ROLE_KEY"):
    sys.exit("NEXT_PUBLIC_SUPABASE_ANON_KEY must be a Supabase publishable key or legacy anon JWT.")
if not re.fullmatch(r"pk_test_[a-zA-Z0-9_-]+", os.getenv("NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY", "")):
    sys.exit("Provide a Stripe test publishable key in NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY.")
PY

if [[ "$mode" == --validate-only ]]; then
  echo "Client build inputs validated"
  exit 0
fi

unset SUPABASE_SERVICE_ROLE_KEY SUPABASE_JWT_SECRET STRIPE_SECRET_KEY STRIPE_WEBHOOK_SECRET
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
  args=(--build-arg NEXT_PUBLIC_API_URL --build-arg NEXT_PUBLIC_SUPABASE_URL
        --build-arg NEXT_PUBLIC_SUPABASE_ANON_KEY --build-arg NEXT_PUBLIC_SITE_URL)
  if [[ "$client" == storefront ]]; then
    port=3001
    marker="Welcome back to EcomSaaS"
    export NEXT_PUBLIC_SITE_URL="$STOREFRONT_URL" NEXT_PUBLIC_VENDOR_URL="$VENDOR_URL"
    args+=(--build-arg NEXT_PUBLIC_VENDOR_URL --build-arg NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY)
  else
    port=3002
    marker="Vendor Login"
    export NEXT_PUBLIC_SITE_URL="$VENDOR_URL" NEXT_PUBLIC_STOREFRONT_URL="$STOREFRONT_URL"
    args+=(--build-arg NEXT_PUBLIC_STOREFRONT_URL)
    unset NEXT_PUBLIC_VENDOR_URL NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY
  fi
  echo "Building $client"
  docker build --load --platform "$platform" -f "$dockerfile" \
    --build-arg "CLIENT=$client" --build-arg "CLIENT_PORT=$port" "${args[@]}" -t "$image" .

  # No external network, cookies, host ports or backend credentials. Verify
  # each anonymous login form and one static asset from the standalone server.
  smoke_id="$(docker run --pull=never --platform "$platform" --network none -d "$image")"
  docker exec "$smoke_id" node -e '
    const [, port, marker, site] = process.argv;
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
            !asset || (await get(asset[1])).status !== 200) {
          throw new Error("Unexpected login form or missing Next.js assets");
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
  ' "$port" "$marker" "$NEXT_PUBLIC_SITE_URL"
  cleanup_client
  echo "$client login smoke passed"
done

# Failure of either build or probe must leave both client tags unpublished.
if [[ "$mode" == --no-push ]]; then exit 0; fi
for client in storefront vendor; do
  docker push "$registry/ecomsaas/$client:$tag"
done
