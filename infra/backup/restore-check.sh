#!/usr/bin/env bash
# Verify one archive in isolation. Never connect to a running application database.
set -euo pipefail
umask 077
run=${1:?expected v1/date-id or test/date-id}
[[ "$run" =~ ^(v1|test)/[0-9]{8}T[0-9]{6}Z-[0-9a-f]{16}$ ]]
: "${AGE_IDENTITY:?absolute path to the recovery key}"
[[ "$AGE_IDENTITY" == /* && -r "$AGE_IDENTITY" ]]
dir=$(cd "$(dirname "$0")" && pwd)
work=$(mktemp -d)
container=""
cleanup() {
  if [[ -n "$container" ]]; then docker stop -t 10 "$container" >/dev/null || true; fi
  rm -rf -- "$work"
}
trap cleanup EXIT
cd "$work"
if [[ $run == test/* ]]; then
  cp "${DRILL_DIR:?}/$run/"*.age* .
else
  : "${CLOUDFLARE_ACCOUNT_ID:?}" "${TF_VAR_backup_bucket:?}" "${CHECK_WORKSPACE:?}" "${CHECK_MESSAGE:?}"
  [[ $CHECK_WORKSPACE =~ ^ws_[a-zA-Z0-9_-]+$ && $CHECK_MESSAGE =~ ^[a-zA-Z0-9_-]+$ ]]
  bucket=(--bucket-name "$TF_VAR_backup_bucket" --cf-r2-jurisdiction eu)
  cf r2 objects get "$run/complete.age" "${bucket[@]}" > complete.age
  bun "$dir/inventory.ts" "$run" > files
  while read -r part; do
    cf r2 objects get "$run/$part" "${bucket[@]}" > "$part"
  done < files
fi
age -d -i "$AGE_IDENTITY" complete.age > sums
for name in roles control_plane railway; do
  cat "$name".age.????? > "$name.age"
  rm "$name".age.?????
done
shasum -a 256 roles.age control_plane.age railway.age > actual
cmp sums actual

container=$(docker run --rm -d --network none --log-driver none -e POSTGRES_HOST_AUTH_METHOD=trust \
  pgvector/pgvector:pg17 -c log_statement=none -c log_min_error_statement=panic)
for _ in {1..60}; do
  docker exec "$container" pg_isready -U postgres -d postgres -h 127.0.0.1 >/dev/null 2>&1 && break
  sleep 1
done
sql() { docker exec -i "$container" psql -qAtX -v ON_ERROR_STOP=1 -U postgres -d "$1" -v workspace="${CHECK_WORKSPACE:-}" -v message="${CHECK_MESSAGE:-}"; }
age -d -i "$AGE_IDENTITY" roles.age | sed '/^CREATE ROLE postgres;$/d' | sql postgres >/dev/null
for db in control_plane railway; do
  echo "Restoring $db"
  age -d -i "$AGE_IDENTITY" "$db.age" | docker exec -i "$container" pg_restore -U postgres -d postgres --create --exit-on-error 2>diagnostics
done
if [[ $run == test/* ]]; then
  test "$(echo "SELECT count(*) FROM messages WHERE embedding='[1,2,3]'::vector" | sql railway)" = 1000
  test "$(echo 'SELECT id FROM workspace_registry' | sql control_plane)" = 42
else
  test "$(sql control_plane <<'SQL'
SELECT EXISTS (SELECT FROM workspace_registry WHERE id = :'workspace')
   AND EXISTS (SELECT FROM workspace_memberships WHERE workspace_id = :'workspace');
SQL
)" = t
  test "$(sql railway <<'SQL'
SELECT EXISTS (SELECT FROM messages WHERE workspace_id = :'workspace' AND id = :'message')
   AND EXISTS (SELECT FROM stream_events WHERE workspace_id = :'workspace')
   AND (SELECT indisvalid FROM pg_index WHERE indexrelid = 'public.idx_messages_embedding_approx'::regclass)
   AND (SELECT rolbypassrls FROM pg_roles WHERE rolname = 'threa_system')
   AND NOT (SELECT rolbypassrls FROM pg_roles WHERE rolname = 'threa_app');
SQL
)" = t
fi
echo "Verified both restored databases and roles"
