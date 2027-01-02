#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
work=$(mktemp -d)
db=""
cleanup() {
  if [[ -n "$db" ]]; then docker stop -t 3 "$db" >/dev/null || true; fi
  rm -rf -- "$work"
}
trap cleanup EXIT
export AGE_IDENTITY="$work/identity" DRILL_DIR="$work/archive"
age-keygen -o "$AGE_IDENTITY" 2>/dev/null
AGE_RECIPIENT=$(age-keygen -y "$AGE_IDENTITY")
export AGE_RECIPIENT
mkdir -m 700 "$DRILL_DIR"
cat > "$work/curl" <<'CURL'
#!/bin/bash
set -eu
while [[ $1 != --upload-file ]]; do shift; done
target=/archive/${3#https://example.pages.dev/}
mkdir -p "$(dirname "$target")"
cp "$2" "$target"
printf 201
CURL
chmod 755 "$work/curl"
image=$(docker build -q exporter)
db=$(docker run --rm -d --network none -e POSTGRES_HOST_AUTH_METHOD=trust pgvector/pgvector:pg17)
for _ in {1..40}; do
  docker exec "$db" pg_isready -U postgres -h 127.0.0.1 >/dev/null 2>&1 && break
  sleep 1
done
docker exec -i "$db" psql -X -v ON_ERROR_STOP=1 -U postgres -d postgres <<'SQL'
CREATE DATABASE railway;
CREATE DATABASE control_plane;
REVOKE CONNECT ON DATABASE postgres FROM PUBLIC;
REVOKE CONNECT ON DATABASE template1 FROM PUBLIC;
CREATE ROLE threa_backup LOGIN BYPASSRLS;
GRANT pg_read_all_data TO threa_backup;
ALTER ROLE threa_backup SET default_transaction_read_only=on;
\connect railway
CREATE EXTENSION vector;
CREATE TABLE messages (id int PRIMARY KEY,embedding vector(3));
INSERT INTO messages SELECT i, '[1,2,3]'::vector FROM generate_series(1,1000) i;
ALTER TABLE messages ENABLE ROW LEVEL SECURITY;
CREATE TABLE stream_events(id int PRIMARY KEY);
INSERT INTO stream_events SELECT id FROM messages;
\connect control_plane
CREATE TABLE workspace_registry (id int PRIMARY KEY);
INSERT INTO workspace_registry VALUES (42);
SQL
docker run --rm --user "$(id -u):$(id -g)" --network "container:$db" \
  -v "$work/curl:/usr/local/bin/curl:ro" -v "$DRILL_DIR:/archive" \
  -e PGHOST=127.0.0.1 -e PGSSLMODE=disable -e PREFIX=test -e PGPASSWORD=synthetic -e AGE_RECIPIENT \
  -e UPLOAD_TOKEN="$(openssl rand -hex 32)" -e UPLOAD_URL=https://example.pages.dev "$image"
sets=("$DRILL_DIR"/test/*)
./restore-check.sh "test/${sets[0]##*/}"
