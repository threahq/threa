# Memory service runbook

`apps/memory` runs the GAM engine (`packages/memory`) as a standalone service. A source such as a Slack bridge pushes authors, containers, members and messages through the ingest API with an integration key. People query the memos the engine extracts with a personal key. Memos are only returned from containers the asking user can read.

## Routes

| Route                                               | Key         | Purpose                                                     |
| --------------------------------------------------- | ----------- | ----------------------------------------------------------- |
| `GET /health`                                       | none        | Process is up                                               |
| `GET /readyz`                                       | none        | Database answers; Railway's health check                    |
| `POST /api/ingest/v1/batch`                         | integration | Apply a batch of ingest ops; one result per op              |
| `GET /api/v1/workspaces/:workspaceId/me`            | personal    | Who the key belongs to                                      |
| `POST /api/v1/workspaces/:workspaceId/memos/search` | personal    | Search memos (same body and response as Threa's public API) |
| `POST /api/v1/workspaces/:workspaceId/memos/recall` | personal    | Recall memos relevant to a question                         |
| `GET /api/v1/workspaces/:workspaceId/memos/:memoId` | personal    | One memo with its source messages and their permalinks      |

The path workspace must be the key's workspace. A memo the user cannot read is a 404, the same as a memo that does not exist.

## Run locally

```sh
docker compose -f docker-compose.memory.yml up --build
```

This starts `pgvector/pgvector:pg17` on host port 5460 and the service on port 3030 with `USE_STUB_AI=true`, so no provider key is needed and no model is called. Stub AI makes each top-level message its own conversation and writes one memo per conversation. To run against real models, export `OPENROUTER_API_KEY` and `USE_STUB_AI=false` before `up`.

Without Docker, against any Postgres with the `vector` extension available:

```sh
DATABASE_URL=postgresql://memory:memory@localhost:5460/memory USE_STUB_AI=true bun run --cwd apps/memory start
```

The service runs its migrations on boot: the platform tables from `packages/backend-common`, the record tables from `packages/record`, the memory tables from `packages/memory`, then its own (`ingest_refs`, `ingest_users`, `integration_keys`, `personal_keys`, `ai_daily_spend`).

## Environment

| Variable                     | Required                  | Default | Purpose                                                                                              |
| ---------------------------- | ------------------------- | ------- | ---------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`               | yes                       |         | Postgres 17 connection string. The role must be able to create the `vector` extension on first boot. |
| `PORT`                       | no                        | `3030`  | HTTP port.                                                                                           |
| `USE_STUB_AI`                | no                        | `false` | `true` boots without provider keys and never calls a model. Not for production.                      |
| `OPENROUTER_API_KEY`         | unless `USE_STUB_AI=true` |         | Provider key for every default model.                                                                |
| `ANTHROPIC_API_KEY`          | no                        |         | Direct Anthropic provider, passed to `createAI`.                                                     |
| `SUBQ_API_KEY`               | no                        |         | SubQ provider; required only if an override selects a `subq:` model.                                 |
| `MEMORY_MODEL_OVERRIDES`     | no                        | `{}`    | JSON object keyed by component path, each value `{ "modelId"?, "temperature"? }`. See below.         |
| `MEMORY_AI_DAILY_BUDGET_USD` | no                        | no cap  | Spend cap per workspace per UTC day, in USD. See below.                                              |
| `LOG_LEVEL`                  | no                        | `info`  | Pino log level.                                                                                      |
| `NODE_ENV`                   | no                        |         | `production` switches logs to JSON. The image sets it.                                               |

Boot fails with a message naming the variable when a value is missing or malformed.

### Model overrides

Component paths: `boundary-extraction`, `memo:classifier`, `memo:memorizer`, `embedding`. Example:

```sh
MEMORY_MODEL_OVERRIDES='{"memo:memorizer":{"modelId":"openrouter:openai/gpt-6-luna","temperature":0.2}}'
```

An unknown path or field, bad JSON, a model id outside the model registry (`packages/agent-runtime/src/ai/models.yaml`), a chat model on `embedding` or an embedding model on any other path, or a model whose provider has no key all stop boot. Pick model ids from `docs/model-reference.md`; the service does not read that file. The defaults are the package defaults in `packages/memory`: `openrouter:openai/gpt-6-luna` for boundary extraction, classification, memorizing and reranking, `openrouter:openai/text-embedding-3-small` for embeddings, and `openrouter:typesafe/jev-1.13` for recall scoring.

### Spend cap

Every model call's reported cost is added to `ai_daily_spend` for its workspace and UTC day, whether or not a cap is set. With `MEMORY_AI_DAILY_BUDGET_USD` set, a call is refused once that day's recorded spend reaches the budget, and the job that made it is deferred to the next UTC midnight rather than failed. The cap is soft: calls already in flight finish and are recorded, so a day can end slightly over budget. Boot logs whether a cap is active.

Provider keys are global. `createProviderAI` in `apps/memory/src/main-deps.ts` is where a per-workspace key would be resolved.

## Set up a workspace and keys

Run these after the service has booted once against the database, since boot migrates it. Each prints `NAME=value` lines; the plaintext key is shown once and only its hash is stored. `setup:workspace` creates a new workspace every time it runs, so run it once per source workspace and keep its output; to replace a lost integration key, use `rotate:integration-key`.

`--source` names the integration that holds the key, such as `slack` for the Slack bridge. Any name works without a code change: a lowercase letter, then lowercase letters, digits, `_` or `-`, 32 characters at most. Anything else is refused with that rule. Each source's external ids are its own, so two sources never collide on an id.

```sh
# A workspace and its integration key for one source
DATABASE_URL=… bun run --cwd apps/memory setup:workspace --source slack

# A personal key for an ingested user, by usr_ id or <source>:<external user id>
DATABASE_URL=… bun run --cwd apps/memory setup:personal-key --workspace ws_… --user slack:U0SYNTHA1

# Replace a workspace's integration key; the old key stops working in the same transaction
DATABASE_URL=… bun run --cwd apps/memory rotate:integration-key --workspace ws_… --source slack
```

A personal key can only be minted for a user the source has already ingested, and never for a guest, external or deactivated user. A user who later becomes one of those is refused on their next request, and ingesting that change revokes their keys.

## Query memos

The `memory` command in `@threahq/cli` is the client for these routes, and `memory mcp serve` gives an agent the same queries as MCP tools. `packages/cli/README.md` covers its config file and the MCP setup.

```sh
export MEMORY_BASE_URL=http://localhost:3030 MEMORY_API_KEY=mem_pk_… MEMORY_WORKSPACE_ID=ws_…
npx -y -p @threahq/cli memory whoami
npx -y -p @threahq/cli memory search "offsite budget"
npx -y -p @threahq/cli memory get memo_…        # source messages with their permalinks
npx -y -p @threahq/cli memory recall "what is the offsite budget?"
```

From a checkout, `bun packages/cli/src/memory-cli.ts` runs the same command. The routes take plain HTTP too:

```sh
curl -X POST "$MEMORY_BASE_URL/api/v1/workspaces/$MEMORY_WORKSPACE_ID/memos/search" \
  -H "Authorization: Bearer $MEMORY_API_KEY" -H "Content-Type: application/json" \
  -d '{"query":"offsite budget"}'
```

## Deploy on Railway

The service is built from `Dockerfile.memory`; `apps/memory/railway.toml` sets the Dockerfile, watch paths and `healthcheckPath = "/readyz"`.

1. Add a Postgres 17 database with pgvector (the `pgvector/pgvector:pg17` image or Railway's pgvector template). The service needs its own database; it does not share Threa's.
2. Add a service from this repository with config path `apps/memory/railway.toml`.
3. Set `DATABASE_URL` to the database's private URL and `OPENROUTER_API_KEY`. Set `MEMORY_AI_DAILY_BUDGET_USD` before the first backfill.
4. Deploy. The first boot runs every migration; `/readyz` turns green once the database answers.
5. Run `setup:workspace` against the database (from a Railway shell or with its public URL) and give the integration key to the source.

## Database extensions

The memory migration runs `CREATE EXTENSION IF NOT EXISTS vector`, so the server must ship pgvector and the role must be allowed to create the extension, or the extension must already exist. The service's schema does not use `pg_trgm`; Threa's backend does, for user search.

## When memos do not appear

Memos are not immediate. A conversation is memorized on the first batch cycle (every 30 seconds) after it settles: an active conversation must be quiet for 30 minutes, and a single-message conversation must be at least 10 minutes old. Expect memos 30 or more minutes after the last message in an exchange.

Check, in order:

1. **The ingest response.** Every op has a result: `applied`, `stale` or `rejected` with a code. `stale` means the op's version is not newer than what is stored, which is expected on a replay. An upsert for a deleted message is always `stale`: a delete is final and a deleted message cannot be restored, whatever the upsert's version. The rejection codes:
   - `unknown_container`: the message or members snapshot names a container that has not been ingested, in this batch or an earlier one.
   - `unknown_author`: the message's author, or the user in `user.revoke_keys`, has not been ingested, or their external id is linked in more than one team.
   - `unknown_member`: a members snapshot names a user that has not been ingested.
   - `order_key_conflict`: a new message's `orderKey` is already held by another message in the same container or thread.
   - `placement_changed`: an upsert for an existing message names a different container or thread parent than the stored one. Messages do not move.

   A body that fails validation is a 400 `VALIDATION_ERROR` and applies nothing; `details` names each failing op by index and field.

   A message with so many unclosed `[` that parsing it would stall the service is stored as plain text: its formatting is dropped and its mentions stay unresolved. The service logs a warning with the message's external id when it does this.

2. **Who wrote it.** Only top-level messages from user authors start boundary extraction. Thread replies and bot authors join a conversation but make no extraction call of their own.
3. **The queue.** Look in `queue_messages` for the workspace: jobs on `boundary.extract`, `memo.batch-process` or `conversation-embedding.generate` with `dlq_at` set have failed for good, and their `last_error` says why. A job with `process_after` at the next UTC midnight was deferred by the spend cap.
4. **The pending items.** `memo_pending_items` rows without `processed_at` are conversations waiting for a batch; they usually wait for the quiet gate.
5. **Access.** Search, recall and get only return memos whose every source container the user can read. A user who is not a member of a private container does not see its memos, and gets 404 on them.

## Cost

The cost comes from four kinds of model call:

- One boundary-extraction call per top-level user message. A 30-day backfill of a busy workspace is thousands of calls.
- Classification and memorizing once per settled conversation.
- One embedding per memo and per conversation.
- Per query: an embedding of the search text, a reranking call in the search modes that rerank, and a scoring call per recall.

All defaults are low-cost models; `docs/model-reference.md` lists their prices. `ai_daily_spend` holds the recorded spend per workspace per UTC day. Set `MEMORY_AI_DAILY_BUDGET_USD` before a large backfill.

Each personal key gets 30 requests a minute across the `/api/v1/workspaces/…` routes; past that they answer 429 until the minute is up.
