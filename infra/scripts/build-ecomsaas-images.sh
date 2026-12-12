#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
exec bash scripts/ops/build-ecomsaas-images.sh "$@"
