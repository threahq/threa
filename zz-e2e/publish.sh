#!/usr/bin/env bash
# Uploads runs/<TAG>/bundle.zip to Seer under a fresh slug; the key is read from the environment and never printed.
set -euo pipefail
RUN=${1:?usage: publish.sh <runDir>}
: "${SEER_API_KEY:?SEER_API_KEY unset}"
slug="wsf-e2e-$(openssl rand -hex 3)"
curl -sS -X PUT --data-binary @"$RUN/bundle.zip" -H "Authorization: Bearer $SEER_API_KEY" "https://seer.build/api/bundles/$slug" > "$RUN/seer-response.json"
node -e 'const r=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));console.log(r.url??JSON.stringify(r))' "$RUN/seer-response.json" | tee "$RUN/seer-url.txt"
