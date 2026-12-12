#!/usr/bin/env bash
# Use the reviewed checkout's real builder with a local fake Docker executable.
set -euo pipefail
repo="$(cd "$(dirname "$0")/../../.." && pwd)"
cd "$repo"
tmp="$(mktemp -d)"
trap 'rm -rf -- "$tmp"' EXIT
export HOME="$tmp" PATH="$tmp:$PATH"
export NEXT_PUBLIC_API_URL=https://api.example.test NEXT_PUBLIC_SUPABASE_URL=https://db.example.test
export STOREFRONT_URL=https://shop.example.test VENDOR_URL=https://vendor.example.test
export NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY=pk_test_fixture NEXT_PUBLIC_SUPABASE_ANON_KEY=sb_publishable_fixture
export REGISTRY=registry.example.test:5000 PORTAINER_API_KEY=private-fixture

export GH_TOKEN=private-fixture SUPABASE_SERVICE_ROLE_KEY=private-fixture
export DOCKER_HOST=tcp://remote.example.test:2345 BUILDX_BUILDER=other
export DOCKER_PLATFORM=linux/amd64
cat > "$tmp/gh" <<'STUB'
#!/usr/bin/env bash
set -eu
[[ "${GH_TOKEN-}" == private-fixture && -z "${PORTAINER_API_KEY-}" ]] || exit 73
sha="$(git rev-parse HEAD)"
if [[ "$2" == */branches/main ]]; then
  echo "$sha"
else
  printf '{"workflow_runs":[{"head_sha":"%s","conclusion":"success"}]}' "$sha"
fi
STUB
cat > "$tmp/docker" <<'STUB'
#!/usr/bin/env bash
set -eu
[[ -z "${PORTAINER_API_KEY-}${SUPABASE_SERVICE_ROLE_KEY-}${GH_TOKEN-}" ]] || exit 74
[[ "$DOCKER_HOST" == unix:///var/run/docker.sock && "$BUILDX_BUILDER" == default ]] || exit 75
case "$1" in
  image)
    if [[ "$3" == --format ]]; then
      ref="$5"
      printf '["%s@sha256:%064d"]\n' "${ref%:*}" 0
    fi ;;
  build)
    python3 - <<'CHECK'
from pathlib import Path
assert Path.cwd().stat().st_mode & 0o077 == 0
for path in Path('packages').iterdir():
    if path.is_dir():
        assert path.stat().st_mode & 0o777 == 0o755
CHECK
    echo build >> "$HOME/sequence" ;;
  push)
    echo "$2" >> "$HOME/sequence"
    if [[ -f "$HOME/fail" && "$2" == *'/worker:'* ]]; then exit 75; fi ;;
  run) echo fixture-container ;;
  info|exec|network|rm|restart) ;;
  *) exit 76 ;;
esac
STUB
chmod +x "$tmp/docker" "$tmp/gh"
[[ "$(command -v docker)" == "$tmp/docker" ]]
touch "$tmp/fail"
if scripts/ops/release-portainer.sh publish > "$tmp/first" 2>&1; then
  echo "Unexpected success on partial publication" >&2
  exit 1
fi
grep -q '/worker:' "$tmp/sequence"
test ! -d "$HOME/.local/share/ecomsaas-releases"
mv "$tmp/fail" "$tmp/done"
: > "$tmp/sequence"
scripts/ops/release-portainer.sh publish > "$tmp/out"
python3 - <<'PY'
from pathlib import Path
import json
folder = Path.home()
files = list((folder/'.local/share/ecomsaas-releases').glob('*.json'))
assert len(files) == 1
assert files[0].stat().st_mode & 0o077 == 0
assert 'private-fixture' not in (folder/'out').read_text()
assert (folder/'out').read_text().count('_DIGEST=sha256:') == 4
record = json.loads(files[0].read_text())
assert set(record['digests']) == {'api', 'worker', 'storefront', 'vendor'}
lines = (folder/'sequence').read_text().splitlines()
assert lines.count('build') == 4
actual = [line for line in lines if line != 'build']
assert actual == [f"{record['registry']}/ecomsaas/{svc}:{record['tag']}" for svc in ('api','worker','storefront','vendor')]
assert 'private-fixture' not in files[0].read_text()
print('Four-image publication and partial-push simulation passed.')
PY
