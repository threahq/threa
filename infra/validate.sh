#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
export TF_DATA_DIR
data=$(mktemp -d)
trap 'rm -rf -- "$data"' EXIT
terraform fmt -check -recursive infra
for root in infra/aws infra/cloudflare; do
  TF_DATA_DIR="$data/$root"
  terraform -chdir="$root" init -backend=false -input=false -lockfile=readonly
  terraform -chdir="$root" validate
  terraform -chdir="$root" test
done
bun test ./infra/
