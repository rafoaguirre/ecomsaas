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
  if [[ -n $rest ]]; then docker stop -t 2 "$rest" >/dev/null || echo "PostgREST cleanup failed" >&2; fi
  if [[ -n $cid ]]; then docker stop -t 2 "$cid" >/dev/null || echo "Container cleanup failed" >&2; fi
  rm -rf -- "$work"
}
cid=
rest=
trap cleanup EXIT

# Never use a linked project, a remote Docker context or a caller-provided database.
unset DOCKER_CONTEXT
export DOCKER_HOST=unix:///var/run/docker.sock
image=postgres:17-alpine@sha256:f9cf3e1f0066f0eb0c48707d864f0ac5941e9ff454a072077d97a4d278d07d73
password=$(openssl rand -hex 24)
password+=':\fixture'
cid=$(POSTGRES_PASSWORD="$password" docker run --rm -d -e POSTGRES_PASSWORD \
  --tmpfs /var/lib/postgresql/data -p 127.0.0.1::5432 "$image")
address=$(docker port "$cid" 5432/tcp)
[[ $address =~ ^127\.0\.0\.1:[0-9]+$ ]]
printf '%s\n' "$password" > "$work/password"
escaped=${password//\\/\\\\}
printf '%s:postgres:postgres:%s\n' "$address" "${escaped//:/\\:}" > "$work/bootstrap.pgpass"
unset password escaped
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
  env -i PATH="$PATH" HOME="$work" DO_NOT_TRACK=1 NO_COLOR=1 PGSSLMODE=disable PGPASSFILE="$work/bootstrap.pgpass" \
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
sql < test/db/fixtures/commerce-grants.sql
sql -c "insert into auth.users(email) values ('buyer@example.test')"
sql -c "insert into public.notification_deliveries(channel,idempotency_key,status,last_error)
  values ('email.order-confirmation','existing','failed','preserved')"
buyer=$(sql -c 'select to_jsonb(p) from public.profiles p')
[[ -n $buyer ]]
[[ $(sql -c "select to_regclass('public.checkout_conflicts') is null") == t ]]

cp supabase/migrations/*.sql "$work/supabase/migrations/"
release_test() {
  env -i PATH="$PATH" HOME="$work" SUPABASE_DB_PASSWORD_FILE="$work/password" \
    python3 -B test/db/cli-preflight.py "$address" "$1"
}
release_test plaintext
# Use a one-day local certificate. No external trust store or linked credentials.
openssl req -x509 -newkey rsa:2048 -nodes -keyout "$work/server.key" -out "$work/server.crt" \
  -subj '/CN=127.0.0.1' -addext 'subjectAltName=IP:127.0.0.1' -days 1 2>/dev/null
docker exec -i "$cid" sh -ec 'umask 077; cat >/tmp/server.key; chown postgres /tmp/server.key' < "$work/server.key"
docker exec -i "$cid" sh -ec 'cat >/tmp/server.crt' < "$work/server.crt"
sql -c "alter system set ssl_cert_file='/tmp/server.crt'"
sql -c "alter system set ssl_key_file='/tmp/server.key'"
sql -c "alter system set ssl=on"
sql -c 'select pg_reload_conf()' >/dev/null
[[ $(sql -c 'show ssl') == on ]]
release_test tls
[[ $(sql -c "select last_error, email_attempts, email_suspended from public.notification_deliveries
  where idempotency_key='existing'") == 'preserved|0|f' ]]
[[ $(sql -c 'set role service_role; select public.backend_ready_20261224() and public.backend_ready_20261225() and public.backend_ready_20261226() and public.backend_ready_20261229()') == t ]]
# Exercise the client functions under their runtime role after a real upgrade.
[[ $(sql -c 'set role authenticated;
  select public.buyer_store(null::public.orders) is null
    and not exists (select from public.vendor_paid_revenue(p_store_id => null, p_from => null, p_to => null))') == t ]]
[[ $(sql -c "set role service_role; select public.operator_health_v1()->>'delivery_failed'") == 1 ]]
for role in anon authenticated; do
  [[ $(sql -c "select has_function_privilege('$role','public.operator_health_v1()','EXECUTE')") == f ]]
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

# Exercise the actual HTTP boundary. The test service role is reachable only
# on loopback inside the disposable database container's network namespace.
postgrest=public.ecr.aws/supabase/postgrest:v14.3@sha256:7c5840727ad683b0fdbfb9810930665b34f8b44884a4dc740aa8844748a2b85e
rest=$(PGPASSWORD="$(cat "$work/password")" docker run --rm -d --network "container:$cid" \
  -e PGPASSWORD -e PGRST_DB_URI=postgres://postgres@127.0.0.1:5432/postgres \
  -e PGRST_SERVER_HOST=127.0.0.1 -e PGRST_DB_ANON_ROLE=service_role "$postgrest")
for attempt in {1..30}; do
  if docker exec "$cid" wget -q -T 2 -O /dev/null http://127.0.0.1:3000/; then break; fi
  if [[ $attempt == 30 ]]; then echo 'PostgREST failed to start' >&2; exit 1; fi
  sleep 1
done

sql <<'SQL'
insert into auth.users(email,raw_user_meta_data)
  values ('settings@example.test','{"role":"Vendor","business_name":"Merchant"}');
insert into public.stores(vendor_profile_id,name,slug,is_active)
  select id,'Tea','tea',false from public.vendor_profiles;
SQL
edit_phone() {
  local body
  body=$(sql -c "select json_build_object('p_id', id, 'p_vendor_profile_id', vendor_profile_id,
    'p_expected', json_build_object('phone_number', null),
    'p_changes', json_build_object('phone_number', '$1')) from public.stores where slug='tea'")
  # Use the API's embedded select and enforce a deadline even if the server retries.
  {
    printf '%s\r\n' 'POST /rpc/edit_store_settings?select=*,vendor_profiles!inner(business_name) HTTP/1.1' \
      'Host: 127.0.0.1' 'Accept: application/vnd.pgrst.object+json' 'Content-Type: application/json' \
      'Connection: close' "Content-Length: ${#body}" ''
    printf '%s' "$body"
  } | docker exec -i "$cid" timeout 5 nc 127.0.0.1 3000
}
first=$(edit_phone 5551111)
[[ $first == 'HTTP/1.1 200 '* ]]
stale=$(edit_phone 5552222)
[[ $stale == 'HTTP/1.1 409 '* && $stale == *'"code":"PT409"'* ]]
[[ $(sql -c "select phone_number, is_active from public.stores where slug='tea'") == '5551111|f' ]]
echo 'PostgREST returned a conflict and preserved the newer store settings.'
