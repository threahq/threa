#!/usr/bin/env bash
set -uo pipefail

trap 'exit 130' INT TERM

attempts=3

for attempt in $(seq 1 "$attempts"); do
  if bunx --no-install wrangler "$@"; then
    exit 0
  fi
  if [ "$attempt" -lt "$attempts" ]; then
    delay=$((attempt * 20))
    echo "::warning::wrangler failed (attempt $attempt/$attempts), retrying in ${delay}s"
    sleep "$delay"
  fi
done

echo "::error::wrangler failed $attempts times"
exit 1
