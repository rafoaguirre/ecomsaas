#!/usr/bin/env bash
# Exercise the real statement splitter. PGlite executes each file as one SQL string.
set -euo pipefail
umask 077
cd "$(dirname "$0")/../.."
export LC_ALL=C
cli="$PWD/tools/db/node_modules/.bin/supabase"
[[ -x "$cli" ]] || { echo 'Install the database tools with pnpm install --frozen-lockfile.' >&2; exit 1; }
work=$(mktemp -d)
cleanup() {
  if [[ -n $cid ]]; then docker stop -t 2 "$cid" >/dev/null || echo "Container cleanup failed" >&2; fi
  rm -rf -- "$work"
}
cid=
trap cleanup EXIT

# Never use a linked project, a remote Docker context or a caller-provided database.
unset DOCKER_CONTEXT
export DOCKER_HOST=unix:///var/run/docker.sock
image=postgres:17-alpine@sha256:f9cf3e1f0066f0eb0c48707d864f0ac5941e9ff454a072077d97a4d278d07d73
password=$(openssl rand -hex 24)
cid=$(POSTGRES_PASSWORD="$password" docker run --rm -d -e POSTGRES_PASSWORD \
  --tmpfs /var/lib/postgresql/data -p 127.0.0.1::5432 "$image")
address=$(docker port "$cid" 5432/tcp)
[[ $address =~ ^127\.0\.0\.1:[0-9]+$ ]]
for attempt in {1..60}; do
  if docker exec "$cid" pg_isready -h 127.0.0.1 -U postgres >/dev/null; then break; fi
  if [[ $attempt == 60 ]]; then echo 'PostgreSQL failed to start' >&2; exit 1; fi
  sleep 1
done

sql() {
  docker exec -i "$cid" psql -XqAt -v ON_ERROR_STOP=1 -U postgres "$@"
}
push_migrations() (
  cd "$work"
  env -i PATH="$PATH" HOME="$work" DO_NOT_TRACK=1 PGSSLMODE=disable PGPASSWORD="$password" \
    "$cli" db push --db-url "postgresql://postgres@$address/postgres" --yes
)

sql < test/db/fixtures/auth.sql
mkdir -p "$work/supabase/migrations"
cp supabase/config.toml "$work/supabase/"
# Stop just before checkout shipping so the upgrade starts with existing data.
for file in supabase/migrations/*.sql; do
  name=${file##*/}
  echo "${name%%_*}" >> "$work/versions"
  if [[ $name < 20261225000001 ]]; then cp "$file" "$work/supabase/migrations/"; fi
done
push_migrations
sql -c "insert into auth.users(email) values ('buyer@example.test')"
buyer=$(sql -c 'select to_jsonb(p) from public.profiles p')
[[ -n $buyer ]]
[[ $(sql -c "select to_regclass('public.checkout_conflicts') is null") == t ]]

cp supabase/migrations/*.sql "$work/supabase/migrations/"
push_migrations
[[ $(sql -c 'set role service_role; select public.backend_ready_20261224() and public.backend_ready_20261225()') == t ]]
for role in anon authenticated; do
  [[ $(sql -c "select has_table_privilege('$role','public.checkout_conflicts','SELECT,INSERT,UPDATE,DELETE')") == f ]]
done

# A repeated push must skip recorded versions. xmin detects rewritten rows.
history="select version, xmin from supabase_migrations.schema_migrations order by version"
before=$(sql -c "$history")
cut -d'|' -f1 <<<"$before" | diff -u "$work/versions" -
push_migrations
[[ $(sql -c "$history") == "$before" ]]
[[ $(sql -c 'select to_jsonb(p) from public.profiles p') == "$buyer" ]]
echo 'CLI install, shipping upgrade and repeat push passed.'
