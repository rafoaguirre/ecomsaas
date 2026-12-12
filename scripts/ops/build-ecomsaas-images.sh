#!/usr/bin/env bash

set -euo pipefail

REGISTRY="${REGISTRY:-localhost:5000}"
PLATFORM="${DOCKER_PLATFORM:-linux/amd64}"
TAG=""
BRANCH_TAG=""
PUSH=1
ALSO_LATEST=0
SERVICES=()

usage() {
  cat <<'USAGE'
Build EcomSaaS images for the Portainer stack and push them to the local registry.

Usage:
  scripts/ops/build-ecomsaas-images.sh [options]

Options:
  --branch <name>       Use <name> as the release tag prefix after sanitizing it.
                        This does not checkout or pull the branch.
  --tag <tag>           Use an explicit release tag prefix. Overrides --branch.
  --registry <host>     Registry host:port. Default: localhost:5000.
  --platform <platform> Build target platform. Default: linux/amd64.
                        Override with DOCKER_PLATFORM or this option.
  --service <name>      Build only one service. Can be repeated.
                        Valid: api, worker
  --no-push             Build locally but do not push to the registry.
  --also-latest         Add a local :latest alias with --no-push.
  -h, --help            Show this help.

Examples:
  scripts/ops/build-ecomsaas-images.sh --branch main
  scripts/ops/build-ecomsaas-images.sh --tag 2026-06-17-alpha
  scripts/ops/build-ecomsaas-images.sh --branch mvp --service api
  scripts/ops/build-ecomsaas-images.sh --no-push

After a successful push, set ECOMSAAS_IMAGE_TAG to the printed tag in Portainer.
USAGE
}

sanitize_tag() {
  printf '%s' "$1" \
    | tr '[:upper:]' '[:lower:]' \
    | sed -E 's#[^a-z0-9_.-]+#-#g; s#^[.-]+##; s#-+$##' \
    | cut -c 1-120
}

print_registry_note() {
  if [ "$PUSH" -eq 0 ]; then
    return
  fi

  cat <<EOF
Note: Docker image references cannot include http://.
If $REGISTRY is a plain HTTP registry, configure this local Docker daemon with
insecure-registries before pushing. Configure the Portainer host the same way
before deploying, because it also pulls from this registry.
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --branch)
      BRANCH_TAG="${2:?--branch requires a value}"
      shift 2
      ;;
    --tag)
      TAG="${2:?--tag requires a value}"
      shift 2
      ;;
    --registry)
      REGISTRY="${2:?--registry requires a value}"
      shift 2
      ;;
    --platform)
      PLATFORM="${2:?--platform requires a value}"
      shift 2
      ;;
    --service)
      SERVICES+=("${2:?--service requires a value}")
      shift 2
      ;;
    --no-push)
      PUSH=0
      shift
      ;;
    --also-latest)
      ALSO_LATEST=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      usage >&2
      exit 2
      ;;
  esac
done

if [ -z "$TAG" ]; then
  if [ -n "$BRANCH_TAG" ]; then
    TAG="$(sanitize_tag "$BRANCH_TAG")"
  else
    TAG="$(git rev-parse --short HEAD)"
  fi
fi

TAG="$(sanitize_tag "$TAG")"
if [ -z "$TAG" ]; then
  echo "Resolved Docker tag is empty" >&2
  exit 2
fi

dockerfile_for_service() {
  case "$1" in
    api) printf '%s\n' "backends/api/Dockerfile" ;;
    worker) printf '%s\n' "backends/worker/Dockerfile" ;;
    *) return 1 ;;
  esac
}

if [ "${#SERVICES[@]}" -eq 0 ]; then
  SERVICES=(api worker)
fi

for service in "${SERVICES[@]}"; do
  if ! dockerfile_for_service "$service" >/dev/null; then
    echo "Unknown service: $service" >&2
    echo "Valid services: api, worker" >&2
    exit 2
  fi
done

# A partial push must never change either image of an existing release.
TAG="${TAG:0:90}-$(python3 -c 'import uuid; print(uuid.uuid4().hex)')"
if [[ "$ALSO_LATEST" == 1 && "$PUSH" == 1 ]]; then
  echo "--also-latest requires --no-push; deploy the unique pair tag" >&2
  exit 2
fi

echo "Registry: $REGISTRY"
echo "Image tag: $TAG"
echo "Platform: $PLATFORM"
echo "Services: ${SERVICES[*]}"
print_registry_note

for service in "${SERVICES[@]}"; do
  image="$REGISTRY/ecomsaas/$service:$TAG"
  dockerfile="$(dockerfile_for_service "$service")"

  echo
  echo "==> Building $image"
  docker build --platform "$PLATFORM" -f "$dockerfile" -t "$image" .
  bash scripts/ops/smoke-image.sh "$service" "$image"
done

for service in "${SERVICES[@]}"; do
  image="$REGISTRY/ecomsaas/$service:$TAG"

  if [ "$ALSO_LATEST" -eq 1 ]; then
    docker tag "$image" "$REGISTRY/ecomsaas/$service:latest"
  fi

  if [ "$PUSH" -eq 1 ]; then
    echo "==> Pushing $image"
    docker push "$image"
  fi
done

echo
[[ "$PUSH" == 1 && " ${SERVICES[*]} " == *" api "* && " ${SERVICES[*]} " == *" worker "* ]] || exit 0
echo "Done. Set this in Portainer:"
echo "REGISTRY=$REGISTRY"
echo "ECOMSAAS_IMAGE_TAG=$TAG"
