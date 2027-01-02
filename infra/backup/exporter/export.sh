#!/bin/bash
set -euo pipefail
umask 077
: "${PGHOST:?}" "${PGPASSWORD:?}" "${UPLOAD_TOKEN:?}" "${AGE_RECIPIENT:?}" "${UPLOAD_URL:?}"
export PGUSER=threa_backup PGDATABASE=railway PGCONNECT_TIMEOUT=12 PGAPPNAME=threa_r2_export
export PGOPTIONS='-c default_transaction_read_only=on -c lock_timeout=15000 -c statement_timeout=0'
export PGSSLMODE="${PGSSLMODE:-require}"
prefix="${PREFIX:-v1}"
[[ "$prefix" == "v1" || "$prefix" == "test" ]]
[[ "$UPLOAD_URL" =~ ^https://[a-z0-9-]+\.pages\.dev$ && "$UPLOAD_TOKEN" =~ ^[a-f0-9]{64}$ ]]
if [[ "$prefix" == "v1" ]]; then
  [[ "$PGHOST" == *.railway.internal && "$PGSSLMODE" == require ]]
fi
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
cd "$work"
id="$(date -u +%Y%m%dT%H%M%SZ)-$(od -An -N8 -tx1 /dev/urandom|tr -d ' \n')"
printf 'Authorization: Bearer %s\n' "$UPLOAD_TOKEN" > auth
unset UPLOAD_TOKEN
echo "backup start $prefix/$id"
stage=preflight
trap 'echo "backup failed at $stage" >&2' ERR
for db in railway control_plane; do
  test "$(psql -XAtqw -v ON_ERROR_STOP=1 -d "$db" <<'SQL'
SELECT NOT pg_is_in_recovery()
   AND current_setting('transaction_read_only') = 'on'
   AND NOT rolsuper AND rolbypassrls
   AND pg_has_role(current_user, 'pg_read_all_data', 'USAGE')
   AND NOT pg_has_role(current_user, 'pg_write_all_data', 'USAGE')
   AND NOT EXISTS (
     SELECT FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relkind IN ('r','p')
       AND has_table_privilege(c.oid, 'INSERT,UPDATE,DELETE,TRUNCATE')
   )
FROM pg_roles WHERE rolname = current_user;
SQL
)" = t
done
test "$(psql -XAtqw -d railway -c "SELECT to_regclass('public.messages') IS NOT NULL AND to_regclass('public.stream_events') IS NOT NULL")" = t
test "$(psql -XAtqw -d control_plane -c "SELECT to_regclass('public.workspace_registry') IS NOT NULL")" = t
stage=roles
pg_dumpall -w --database="$PGDATABASE" --roles-only --no-role-passwords 2>diagnostics | age -r "$AGE_RECIPIENT" -o roles.age
for db in control_plane railway; do
  stage="export-$db"
  pg_dump -w -d "$db" --format=custom --compress=zstd:3 --lock-wait-timeout=15000 --create 2>diagnostics | age -r "$AGE_RECIPIENT" -o "$db.age"
  echo "encrypted $db"
done
sha256sum roles.age control_plane.age railway.age > sums
upload() {
  local file=$1 digest status
  digest=$(sha256sum "$file"|cut -d' ' -f1)
  status=$(curl --silent --show-error --connect-timeout 15 --max-time 180 --retry 3 --retry-delay 3 --retry-connrefused --proto '=https' --header @auth --header "X-Content-SHA256: $digest" --header 'Content-Type: application/octet-stream' --output /dev/null --write-out '%{http_code}' --upload-file "$file" "$UPLOAD_URL/$prefix/$id/$file")
  if [[ "$status" != 201 ]]; then echo "upload failed with HTTP $status" >&2; return 1; fi
}
stage=parts
for f in roles.age control_plane.age railway.age; do
  split -d -a5 -b 32M "$f" "$f."
  rm "$f"
  for part in "$f".?????; do upload "$part"; rm "$part"; done
done
stage=commit
age -r "$AGE_RECIPIENT" -o complete.age sums
upload complete.age
echo "backup complete $prefix/$id"
