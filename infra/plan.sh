#!/usr/bin/env bash
# Run only on a trusted checkout. Plans can contain sensitive state.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
case "${1:-}" in
  aws|cloudflare)
    : "${TF_STATE_BUCKET:?}" "${TF_STATE_ACCOUNT_ID:?}"
    versioning=$(aws s3api get-bucket-versioning --bucket "$TF_STATE_BUCKET" \
      --expected-bucket-owner "$TF_STATE_ACCOUNT_ID" --query Status --output text)
    if [[ "$versioning" != Enabled ]]; then
      echo "State bucket versioning must be enabled" >&2
      exit 1
    fi
    terraform -chdir="infra/$1" init -input=false -lockfile=readonly -reconfigure \
      -backend-config="bucket=$TF_STATE_BUCKET"
    terraform -chdir="infra/$1" plan -input=false -detailed-exitcode -lock-timeout=30s
    ;;
  railway|recovery)
    : "${RAILWAY_PROJECT_ID:?}" "${RAILWAY_ENVIRONMENT_ID:?}"
    railway config plan --file ".railway/$1.ts" --environment "$RAILWAY_ENVIRONMENT_ID" --detailed-exit-code
    ;;
  *)
    echo "Usage: infra/plan.sh aws|cloudflare|railway|recovery" >&2
    exit 1
    ;;
esac
