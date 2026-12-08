#!/usr/bin/env bash
# Upgrade E2E: seed on BASE, upgrade to HEAD on the same database and the same browser profile, verify by use.
#   zz-e2e/run.sh <BASE sha> <HEAD sha> <TAG>
# Needs E/.env (DATABASE_URL, SESSION_COOKIE_NAME, USE_STUB_AUTH=true, no NODE_ENV) and the claimed port block below.
# Everything lands in zz-e2e/runs/<TAG>/ ; the databases threa_wsf_e2e_<TAG>[_cp] are dropped and recreated first.
set -euo pipefail

BASE=${1:?usage: run.sh <BASE sha> <HEAD sha> <TAG>}
HEAD_SHA=${2:?usage: run.sh <BASE sha> <HEAD sha> <TAG>}
TAG=${3:?usage: run.sh <BASE sha> <HEAD sha> <TAG>}
[[ $TAG =~ ^[a-z0-9]+$ ]] || { echo "TAG must match [a-z0-9]+" >&2; exit 2; }

E=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
[[ $E == */threa.wsf-e2e ]] || { echo "refusing to run outside the wsf-e2e worktree: $E" >&2; exit 2; }
cd "$E"

SESSION=wsf-e2e
export E2E_PORT_FRONTEND=${E2E_PORT_FRONTEND:-20450} E2E_PORT_ROUTER=${E2E_PORT_ROUTER:-20451} E2E_PORT_BACKEND=${E2E_PORT_BACKEND:-20452}
export E2E_PORT_CP=${E2E_PORT_CP:-20476} E2E_PORT_INSPECTOR=${E2E_PORT_INSPECTOR:-20460}
PORTS=("$E2E_PORT_FRONTEND" "$E2E_PORT_ROUTER" "$E2E_PORT_BACKEND" "$E2E_PORT_CP" "$E2E_PORT_INSPECTOR")
DB=threa_wsf_e2e_$TAG
CPDB=${DB}_cp
RUN=$E/zz-e2e/runs/$TAG
STARTED=$(date -Is)

say() { printf '\n== %s\n' "$*"; }
pg() { docker exec threa-postgres-1 psql -U threa -d "$1" -v ON_ERROR_STOP=1 -tAF $'\t' -c "$2"; }
strip_ansi() { sed 's/\x1b\[[0-9;]*m//g' "$1"; }

listeners() { local p; for p in "${PORTS[@]}"; do ss -ltnpH "sport = :$p" 2>/dev/null; done; }

# Kills only the tmux session; a listener that outlives it is killed only when its cwd is inside E.
stop_stack() {
  tmux kill-session -t "=$SESSION" 2>/dev/null || true
  local i p pid cwd
  for i in $(seq 1 30); do [[ -z "$(listeners)" ]] && return 0; read -t 1 < /dev/zero || true; done
  for p in "${PORTS[@]}"; do
    for pid in $(ss -ltnpH "sport = :$p" | grep -o 'pid=[0-9]*' | cut -d= -f2 | sort -u); do
      cwd=$(readlink -f "/proc/$pid/cwd" 2>/dev/null || true)
      if [[ $cwd == "$E" || $cwd == "$E"/* ]]; then kill "$pid" || true; else echo "listener :$p pid $pid cwd=$cwd is outside E, left alone" >&2; fi
    done
  done
  for i in $(seq 1 15); do [[ -z "$(listeners)" ]] && return 0; read -t 1 < /dev/zero || true; done
  echo "ports still busy:" >&2; listeners >&2; return 1
}

reset_db() {
  [[ $DB =~ ^threa_wsf_e2e_[a-z0-9]+$ ]] || { echo "refusing to drop $DB" >&2; exit 2; }
  local d
  for d in "$CPDB" "$DB"; do pg postgres "DROP DATABASE IF EXISTS $d WITH (FORCE)" >/dev/null; done
  pg postgres "CREATE DATABASE $DB" >/dev/null
}

checkout() {
  [[ -z "$(git status --porcelain --untracked-files=no)" ]] || { echo "tracked changes in E, refusing to switch commits" >&2; git status --short >&2; exit 1; }
  git checkout -q --detach "$1"
  (bun install --frozen-lockfile 2>&1 || bun install 2>&1) | tail -3
  node zz-e2e/patch-dev.mjs
}

use_env() {
  [[ -f .env ]] || { echo "E/.env missing" >&2; exit 1; }
  sed -i "s#^DATABASE_URL=.*#DATABASE_URL=postgresql://threa:threa@localhost:5454/$DB#" .env
  grep -q '^SESSION_COOKIE_NAME=' .env && grep -q '^USE_STUB_AUTH=true' .env && ! grep -q '^NODE_ENV=' .env || { echo ".env must set SESSION_COOKIE_NAME and USE_STUB_AUTH=true and not NODE_ENV" >&2; exit 1; }
}

wait_ready() {
  local log=$1 deadline=$((SECONDS + 300))
  while (( SECONDS < deadline )); do
    tmux has-session -t "=$SESSION" 2>/dev/null || { echo "stack session died; log tail:" >&2; strip_ansi "$log" | tail -40 >&2; return 1; }
    if curl -sf "http://127.0.0.1:$E2E_PORT_FRONTEND/" >/dev/null \
      && curl -sf "http://127.0.0.1:$E2E_PORT_BACKEND/health" >/dev/null \
      && curl -sf "http://127.0.0.1:$E2E_PORT_CP/health" >/dev/null \
      && [[ $(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$E2E_PORT_ROUTER/") != 000 ]] \
      && grep -q 'QueueManager started' "$log"; then
      return 0
    fi
    read -t 3 < /dev/zero || true
  done
  echo "stack not ready after 300s; log tail:" >&2; strip_ansi "$log" | tail -40 >&2; return 1
}

# env -i: the stack gets no inherited keys (AI, Seer, ~/.threa.env.agents); .env supplies the rest.
start_stack() {
  local log=$RUN/stack-$1.log
  : > "$log"
  tmux new-session -d -s "$SESSION" -c "$E" "env -i HOME='$HOME' PATH='$PATH' USER='$USER' LANG=C.UTF-8 TERM=xterm COMPOSE_PROJECT_NAME=threa DEV_FRONTEND_PORT='$E2E_PORT_FRONTEND' bash -c 'bun zz-e2e/dev-e2e.ts 2>&1 | tee -a \"$log\"'"
  wait_ready "$log"
}

dump_migrations() { # phase
  pg "$DB" "select name, executed_at from umzug_migrations order by name" > "$RUN/sql/mig-$1.tsv"
  pg "$CPDB" "select name, executed_at from umzug_migrations order by name" > "$RUN/sql/mig-$1-cp.tsv" 2>/dev/null || : > "$RUN/sql/mig-$1-cp.tsv"
}

# table, NULL count, total for every base table that has a workspace_id column (partitions excluded)
null_counts() { # db outfile
  pg "$1" "select c.table_name,
      (xpath('/row/n/text()', query_to_xml(format('select count(*) as n from %I where workspace_id is null', c.table_name), false, true, '')))[1]::text,
      (xpath('/row/n/text()', query_to_xml(format('select count(*) as n from %I', c.table_name), false, true, '')))[1]::text
    from information_schema.columns c
    join information_schema.tables t on t.table_schema = c.table_schema and t.table_name = c.table_name and t.table_type = 'BASE TABLE'
    where c.table_schema = 'public' and c.column_name = 'workspace_id'
      and not exists (select 1 from pg_inherits i join pg_class pc on pc.oid = i.inhrelid where pc.relname = c.table_name)
    order by 1" > "$2"
}

backfill_queue() { # outfile
  pg "$DB" "select queue_name, workspace_id, process_after, completed_at, dlq_at, claimed_count, coalesce(last_error, '') from queue_messages where queue_name like 'backfill%' order by process_after" > "$1"
}

ERR_RE='ERROR|FATAL|hadErrors.*true|[Mm]igration.*(fail|error)|does not exist|UnhandledPromise|Unhandled rejection|Cannot find'
log_errors() { # log from to outfile (1-based line range of the ANSI-stripped log)
  strip_ansi "$1" | sed -n "$2,$3p" | grep -nE "$ERR_RE" | head -200 > "$4" || true
}

finalize() {
  say "bundle"
  rm -rf "$RUN/bundle" "$RUN/bundle.zip"
  node zz-e2e/bundle.mjs "$RUN" "$RUN/bundle"
  (cd "$RUN/bundle" && zip -qr ../bundle.zip . -x bundle.zip)
  if [[ -n ${SEER_API_KEY:-} ]]; then zz-e2e/publish.sh "$RUN"; else echo "SEER_API_KEY unset: run zz-e2e/publish.sh $RUN from a shell that has it"; fi
}

write_meta() {
  node -e 'const [f,tag,base,head,ports,started,finished]=process.argv.slice(1);require("fs").writeFileSync(f,JSON.stringify({tag,base,head,ports,startedAt:started,finishedAt:finished},null,2))' \
    "$RUN/meta.json" "$TAG" "$BASE" "$HEAD_SHA" "${PORTS[*]}" "$STARTED" "${1:-}"
}

# ---------------------------------------------------------------- run
say "reset ($DB)"
stop_stack
use_env
reset_db
rm -rf "$RUN"
mkdir -p "$RUN/data" "$RUN/sql" "$RUN/shots"
write_meta ""

say "phase A: BASE $BASE"
checkout "$BASE"
start_stack A
set +e; node zz-e2e/drive.mjs seed --run "$RUN"; SEED_RC=$?; set -e
dump_migrations A
stop_stack
if [[ $SEED_RC -ne 0 ]]; then
  echo "seed failed (rc $SEED_RC), not upgrading" >&2
  write_meta "$(date -Is)"; finalize; exit 1
fi

say "phase B: HEAD $HEAD_SHA"
checkout "$HEAD_SHA"
git diff --stat "$BASE" "$HEAD_SHA" -- scripts/dev.ts scripts/lib apps/frontend/vite.config.ts > "$RUN/dev-diff.txt" || true
start_stack B
dump_migrations B
BOOT_LINES=$(strip_ansi "$RUN/stack-B.log" | wc -l)
log_errors "$RUN/stack-B.log" 1 "$BOOT_LINES" "$RUN/sql/log-errors-B.txt"
null_counts "$DB" "$RUN/sql/nulls-boot.tsv"
null_counts "$CPDB" "$RUN/sql/nulls-boot-cp.tsv" || : > "$RUN/sql/nulls-boot-cp.tsv"
backfill_queue "$RUN/sql/backfill-boot.tsv"

set +e
node zz-e2e/drive.mjs verify --run "$RUN"; VERIFY_RC=$?
node zz-e2e/drive.mjs fresh --run "$RUN"; FRESH_RC=$?
set -e

null_counts "$DB" "$RUN/sql/nulls-end.tsv"
backfill_queue "$RUN/sql/backfill-end.tsv"
log_errors "$RUN/stack-B.log" "$((BOOT_LINES + 1))" 9999999 "$RUN/sql/log-errors-B-use.txt"
stop_stack
write_meta "$(date -Is)"
finalize
say "done: verify rc=$VERIFY_RC fresh rc=$FRESH_RC; ports free: $([[ -z "$(listeners)" ]] && echo yes || echo NO)"
