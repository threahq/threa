#!/usr/bin/env bash
# Schedule on a private runner. Keep account information and plan output out of notifications.
set -uo pipefail
cd "$(dirname "$0")/.." || exit 1
result=0
for target in aws cloudflare railway recovery; do
  infra/plan.sh "$target" </dev/null >/dev/null 2>&1
  case $? in
    0) echo "$target clean" ;;
    2) echo "$target changes pending"; result=1 ;;
    *) echo "$target plan unavailable"; result=1 ;;
  esac
done
if ! infra/pages.sh >/dev/null 2>&1; then
  echo "Pages bindings changed or unavailable"
  result=1
fi
if ! bun infra/backup/status.ts >/dev/null 2>&1; then
  echo "Backup stale or inventory unavailable"
  result=1
fi
exit "$result"
