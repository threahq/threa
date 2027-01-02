#!/usr/bin/env bash
set -euo pipefail

image="$1"
for attempt in 1 2 3 4 5; do
  docker pull "$image" && exit 0
  if [ "$attempt" -lt 5 ]; then
    echo "docker pull $image failed (attempt $attempt/5), retrying in $((attempt * 5))s"
    sleep $((attempt * 5))
  fi
done
exit 1
