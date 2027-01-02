#!/usr/bin/env bash
set -euo pipefail

run_id=$(gh api "repos/$GITHUB_REPOSITORY/actions/artifacts?name=frontend-retained-assets&per_page=100" --jq '
  [.artifacts[]
    | select(.expired | not)
    | select(.workflow_run.head_branch == "main" and .workflow_run.head_repository_id == .workflow_run.repository_id)]
  | max_by(.created_at) | .workflow_run.id // empty')

if [ -z "$run_id" ]; then
  echo "::warning::No retained frontend assets found, so open tabs on earlier builds lose their lazy chunks" >&2
fi
echo "run-id=$run_id"
