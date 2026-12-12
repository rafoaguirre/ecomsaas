#!/usr/bin/env bash
# Operator CLI for the five-service test stack. Never source checkout files.
set -euo pipefail
umask 077
cd "$(dirname "${BASH_SOURCE[0]}")/../.."
exec python3 -I scripts/ops/release_portainer.py "$@"
