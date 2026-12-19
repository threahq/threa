#!/usr/bin/env bash
# Pages deployments and their secrets stay outside Terraform state.
set -euo pipefail
: "${CLOUDFLARE_ACCOUNT_ID:?}" "${BACKUP_PAGES_PROJECT:?}" "${NOTICE_PAGES_PROJECT:?}"
: "${TF_VAR_backup_bucket:?}" "${TF_VAR_notice_bucket:?}"
cf pages get "$BACKUP_PAGES_PROJECT" | jq -e --arg bucket "$TF_VAR_backup_bucket" '
  .deployment_configs.production |
  .r2_buckets.ARCHIVE.name == $bucket and .r2_buckets.ARCHIVE.jurisdiction == "eu" and
  (.env_vars | has("UPLOAD_HASH"))' >/dev/null
cf pages get "$NOTICE_PAGES_PROJECT" | jq -e --arg bucket "$TF_VAR_notice_bucket" '
  .deployment_configs.production |
  .r2_buckets.SERVICE_NOTICES.name == $bucket and
  (.env_vars | has("NOTICE_ACCESS_AUD") and has("NOTICE_ACCESS_ISSUER"))' >/dev/null
