---
name: prod-db-readonly
description: >-
  Read production data read-only. Use when inspecting a production workspace
  (streams, messages, members) for troubleshooting, investigating a production
  data inconsistency, verifying what's actually in a workspace's rows (vs. what
  the API/UI shows), confirming row counts after a backfill, or any other
  read-only forensic dig. Covers the read-only public API key, psql with
  $POSTGRESQL_PROD_READ_ONLY_CONN_STRING, and the HTTPS apps/db-read-proxy for
  Claude Code web sessions. Not for writes: every path is read-only.
---

# Prod read-only

## Start with the API

What a user sees (streams, messages, members, memos, metadata) comes from the public API with the read-only key, through the `threa` CLI (`threa-cli` skill) bound to production:

```bash
env -u THREA_CONFIG THREA_BASE_URL="$THREA_PROD_BASE_URL" THREA_API_KEY="$THREA_PROD_READ_ONLY_API_KEY" \
  THREA_WORKSPACE_ID="$THREA_PROD_DEFAULT_WORKSPACE" bun packages/cli/src/cli.ts <group> <verb> --json
```

- `$THREA_PROD_READ_ONLY_API_KEY` belongs to a real user: every call shows up as that user's activity. Stay on reads.
- Never write with a production key. A write needs a target and key the developer supplied explicitly.
- A missing scope returns 403 `INSUFFICIENT_SCOPE` naming `details.requiredScopes`, except for keys pinned before API version 2026-12-14, where it returns 404: then a 404 can mean the key lacks the scope, not that the row is missing.
- The contract is `apps/backend/src/features/public-api/routes.ts` and `docs/public-api/openapi.json`.

Use SQL when the answer lives in columns the API doesn't return, needs a join or aggregate, or the API and the DB may disagree. Backlogs, deploy state and logs: `bun run monitor` (`monitor-prod` skill) first.

## SQL access

Both paths end on the same Postgres role with `SELECT`-only grants.

- **psql direct**, from a terminal with raw TCP egress: `psql "$POSTGRESQL_PROD_READ_ONLY_CONN_STRING"`. It points at a Railway TCP proxy (`*.proxy.rlwy.net`).
- **HTTPS proxy**, from Claude Code on the web. Web sessions allow only HTTP(S) egress at every network access level, so `psql` hangs. Check with `timeout 5 psql "$POSTGRESQL_PROD_READ_ONLY_CONN_STRING" -tAc 'SELECT 1'`; a timeout means use the proxy:

  ```bash
  curl -sS -X POST "$DB_READ_PROXY_URL/query" -H "Content-Type: application/json" \
    -H "X-Proxy-Secret: $DB_READ_PROXY_SECRET" \
    -d '{"sql":"SELECT id, slug FROM workspaces WHERE id = $1","params":["ws_..."]}' | jq .
  ```

  One read-only statement per request, a 5 s timeout and a row cap; rows come back positional with `columns`. Guards live in `apps/db-read-proxy`.

Column truth is in the migrations: `apps/backend/src/db/migrations/` and `packages/memory/migrations/`. Read the latest ones touching a table before querying it.

## Safety

- Real user data. Project only the columns you need; `messages.content_markdown`, `users.email` and similar are private.
- No `pg_dump`, no exfiltration. Never paste rows with user content into chat, commits or external systems. Report counts, ids and structural facts; when the developer asks for a row, return only the needed columns and flag that it includes user-authored text.
- Scope domain queries with `WHERE workspace_id = '<id>'` (INV-8). Unbounded scans of `messages` or `stream_events` touch every workspace and are slow.
- Report the query you ran so it can be re-run.
- Fixing bad data needs a write-capable role: propose the SQL or API call and hand it to the developer.
