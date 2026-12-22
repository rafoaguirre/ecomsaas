#!/usr/bin/env bash
# Exercise only Redis under a unique project. Never reuse a deployed volume.
set -euo pipefail
cd "$(dirname "$0")/../../.."
project="redis-test-$(openssl rand -hex 10)"
digest="sha256:$(openssl rand -hex 32)"
export API_DIGEST="$digest" WORKER_DIGEST="$digest" VENDOR_DIGEST="$digest" STOREFRONT_DIGEST="$digest"
export REGISTRY=registry.example.test ECOMSAAS_IMAGE_TAG=fixture
export SUPABASE_URL=https://db.example.test SUPABASE_ANON_KEY=fixture
export SUPABASE_SERVICE_ROLE_KEY=fixture SUPABASE_JWT_SECRET=fixture
export STRIPE_SECRET_KEY=fixture STRIPE_PUBLISHABLE_KEY=pk_test_fixture
export STOREFRONT_URL=https://shop.example.test VENDOR_URL=https://vendor.example.test
REDIS_PASSWORD="$(openssl rand -hex 32)"
export REDIS_PASSWORD
compose=(docker compose --env-file /dev/null -p "$project" -f docker-compose.portainer.yml)
trap '"${compose[@]}" down --volumes' EXIT
"${compose[@]}" up -d --no-deps --wait --wait-timeout 60 redis
"${compose[@]}" exec -T redis redis-cli ping | grep -q NOAUTH
"${compose[@]}" exec -T redis sh -ec 'REDISCLI_AUTH="$REDIS_PASSWORD" redis-cli ping' | grep -qx PONG
