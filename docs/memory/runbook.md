# Memory service runbook

`apps/memory` runs the GAM engine (`packages/memory`) as a standalone service. A source such as a Slack bridge pushes authors, containers, members and messages through the ingest API with an integration key. People query the memos the engine extracts with a personal key. Memos are only returned from containers the asking user can read.

## Routes

| Route                                                               | Key         | Purpose                                                     |
| ------------------------------------------------------------------- | ----------- | ----------------------------------------------------------- |
| `GET /health`                                                       | none        | Process is up                                               |
| `GET /readyz`                                                       | none        | Database answers; Railway's health check                    |
| `POST /api/ingest/v1/batch`                                         | integration | Apply a batch of ingest ops; one result per op              |
| `GET /api/ingest/v1/containers/off`                                 | integration | External ids of this source's containers memory is off for  |
| `GET /api/v1/workspaces/:workspaceId/me`                            | personal    | Who the key belongs to                                      |
| `DELETE /api/v1/workspaces/:workspaceId/keys/current`               | personal    | Revoke the calling key; 204                                 |
| `GET /api/v1/workspaces/:workspaceId/channels`                      | personal    | Containers the user can access, with their memory state     |
| `PATCH /api/v1/workspaces/:workspaceId/channels/:id`                | personal    | Switch memory on or off for one container                   |
| `POST /api/v1/workspaces/:workspaceId/search`                       | personal    | Search messages, each hit with its source and permalink     |
| `POST /api/v1/workspaces/:workspaceId/memos/search`                 | personal    | Search memos (same body and response as Threa's public API) |
| `POST /api/v1/workspaces/:workspaceId/memos/recall`                 | personal    | Recall memos relevant to a question                         |
| `GET /api/v1/workspaces/:workspaceId/memos/:memoId`                 | personal    | One memo with its source messages and their permalinks      |
| `GET /api/v1/workspaces/:workspaceId/conversations`                 | personal    | Conversations the user can read, newest activity first      |
| `GET /api/v1/workspaces/:workspaceId/conversations/:conversationId` | personal    | One conversation with its messages and their permalinks     |
| `POST /api/oauth/device_authorization`                              | none        | Start a `memory connect` sign-in (RFC 8628)                 |
| `POST /api/oauth/token`                                             | none        | The device polls here for its personal key                  |
| `GET /connect`, `POST /connect`                                     | none        | The browser enters and confirms the code                    |
| `GET /connect/finish`                                               | none        | The browser lands here after signing in, and approves       |
| `POST /api/ingest/v1/vouch`                                         | integration | An identity integration vouches for a signed-in browser     |

The path workspace must be the key's workspace. A memo the user cannot read is a 404, the same as a memo that does not exist. The sign-in routes are described under [Sign in with `memory connect`](#sign-in-with-memory-connect).

### Conversations

Memory groups messages into conversations, and message search names the conversation of each hit. `GET …/conversations` lists the conversations in containers the user can read, newest activity first, as `{ data, hasMore, cursor? }`. `stream` keeps one container and its threads (a thread id narrows to its container), `limit` is 1 to 100 (default 50), and `cursor` is the value the previous page returned. Each row names its stream, and the channel a thread hangs under, the way a search hit does. `GET …/conversations/:conversationId` returns the conversation with its first 100 messages, oldest first, each with its author and permalink, and `hasMoreMessages` when there are more. A conversation the user cannot read is a 404, the same as one that does not exist. `memory conversations list|read` and the MCP tools `list_conversations` and `read_conversation` call these routes.

## Run locally

```sh
docker compose -f docker-compose.memory.yml up --build
```

This starts `pgvector/pgvector:pg17` on host port 5460 and the service on port 3030, both bound to 127.0.0.1, with `USE_STUB_AI=true`, so no provider key is needed and no model is called. Stub AI makes each top-level message its own conversation and writes one memo per conversation. To run against real models, export `OPENROUTER_API_KEY` and `USE_STUB_AI=false` before `up`. To reach the service from other machines, put a reverse proxy on the host in front of port 3030 rather than publishing the port: the service takes the client address from `X-Forwarded-For`, so a client that reaches it directly could pick its own address and dodge the per-address rate limits.

Without Docker, against any Postgres with the `vector` extension available:

```sh
DATABASE_URL=postgresql://memory:memory@localhost:5460/memory USE_STUB_AI=true bun run --cwd apps/memory start
```

The service runs its migrations on boot: the platform tables from `packages/backend-common`, the record tables from `packages/record`, the memory tables from `packages/memory`, then its own (`ingest_refs`, `ingest_users`, `integration_keys`, `personal_keys`, `ai_daily_spend`, `device_authorizations`).

## Environment

| Variable                     | Required                 | Default | Purpose                                                                                              |
| ---------------------------- | ------------------------ | ------- | ---------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`               | yes                      |         | Postgres 17 connection string. The role must be able to create the `vector` extension on first boot. |
| `PORT`                       | no                       | `3030`  | HTTP port.                                                                                           |
| `USE_STUB_AI`                | no                       | `false` | `true` boots without provider keys and never calls a model. Not for production.                      |
| `OPENROUTER_API_KEY`         | for `openrouter:` models |         | Provider key for every default model. Not needed once overrides move every path off OpenRouter.      |
| `ANTHROPIC_API_KEY`          | for `anthropic:` models  |         | Direct Anthropic provider, for language models.                                                      |
| `SUBQ_API_KEY`               | for `subq:` models       |         | SubQ provider, for language models.                                                                  |
| `OPENAI_API_KEY`             | for `openai:` models     |         | Direct OpenAI provider, for the embedding model and language models.                                 |
| `TYPESAFE_API_KEY`           | for `typesafe:` models   |         | Direct TypeSafe provider, for the decisions model only.                                              |
| `MEMORY_MODEL_OVERRIDES`     | no                       | `{}`    | JSON object keyed by component path, each value `{ "modelId"?, "temperature"? }`. See below.         |
| `MEMORY_AI_DAILY_BUDGET_USD` | no                       | no cap  | Spend cap per workspace per UTC day, in USD. See below.                                              |
| `MEMORY_PUBLIC_URL`          | with `SIGN_IN_URL`       |         | This service's public origin, such as `https://memory.example.com`. Turns on `memory connect`.       |
| `SIGN_IN_URL`                | with `MEMORY_PUBLIC_URL` |         | The identity integration's sign-in page, such as the bridge's `https://…/slack/connect`.             |
| `LOG_LEVEL`                  | no                       | `info`  | Pino log level.                                                                                      |
| `NODE_ENV`                   | no                       |         | `production` switches logs to JSON. The image sets it.                                               |

Boot fails with a message naming the variable when a value is missing or malformed. Unless `USE_STUB_AI=true`, it also fails when a component path's model needs a provider key that is unset, naming the path and the variable.

### Model overrides

Every model the service calls has a component path. The defaults are the package defaults in `packages/memory`.

| Path                  | Kind                  | Default                                    | Used for                                                                             |
| --------------------- | --------------------- | ------------------------------------------ | ------------------------------------------------------------------------------------ |
| `boundary-extraction` | language              | `openrouter:openai/gpt-6-luna`             | Conversation names and summaries; placing messages when the decisions model is down. |
| `memo:classifier`     | language              | `openrouter:openai/gpt-6-luna`             | Judging what is worth a memo when the decisions model is down.                       |
| `memo:memorizer`      | language              | `openrouter:openai/gpt-6-luna`             | Writing memos.                                                                       |
| `memo:reranker`       | language              | `openrouter:openai/gpt-6-luna`             | Reranking memo search results.                                                       |
| `search:expansion`    | language              | `openrouter:openai/gpt-6-luna`             | Rewriting the query in `deep` message search.                                        |
| `search:refine`       | language              | `openrouter:openai/gpt-6-luna`             | `refine` in message search.                                                          |
| `decisions`           | decisions or language | `openrouter:typesafe/jev-1.13`             | Placing messages, judging memos, recall scoring and message search scoring.          |
| `embedding`           | embedding             | `openrouter:openai/text-embedding-3-small` | Memo, conversation, message and query embeddings.                                    |

Example:

```sh
MEMORY_MODEL_OVERRIDES='{"memo:memorizer":{"modelId":"openrouter:openai/gpt-6-luna","temperature":0.2}}'
```

Only `boundary-extraction`, `memo:classifier` and `memo:memorizer` take a `temperature`; their components are the ones that read it.

These stop boot: an unknown path or field, bad JSON, a model id not written as `provider:model`, a `temperature` on a path that does not take one, a model the service cannot run and price, a model of the wrong kind for its path, a model whose provider has no key, and a `temperature` for an `openai:` or `subq:` model, which take none (a component's default temperature is left out for them). A model can run when it is an OpenRouter model in the model registry (`packages/agent-runtime/src/ai/models.yaml`), an OpenRouter decisions model (`openrouter:typesafe/...`), or a direct model listed in a price table in `packages/agent-runtime/src/ai/ai.ts`. Pick model ids from `docs/model-reference.md`; the service does not read that file.

Do not change the embedding model away from `text-embedding-3-small`. That is unsupported: the distance cutoffs for search and memo dedup are calibrated to it and the vector columns are `vector(1536)`, so another model needs the cutoffs recalibrated and a schema change. `openai:text-embedding-3-small` and `openrouter:openai/text-embedding-3-small` are the same model, so either works.

#### Without OpenRouter

To call each vendor directly, set the three keys and move every path off OpenRouter:

```sh
ANTHROPIC_API_KEY=...
TYPESAFE_API_KEY=...
OPENAI_API_KEY=...
MEMORY_MODEL_OVERRIDES='{
  "boundary-extraction": {"modelId": "anthropic:claude-haiku-5-5"},
  "memo:classifier": {"modelId": "anthropic:claude-haiku-5-5"},
  "memo:memorizer": {"modelId": "anthropic:claude-haiku-5-5"},
  "memo:reranker": {"modelId": "anthropic:claude-haiku-5-5"},
  "search:expansion": {"modelId": "anthropic:claude-haiku-5-5"},
  "search:refine": {"modelId": "anthropic:claude-haiku-5-5"},
  "decisions": {"modelId": "typesafe:jev-1.13.0"},
  "embedding": {"modelId": "openai:text-embedding-3-small"}
}'
```

Leave `OPENROUTER_API_KEY` unset. The service prices each direct call itself, so the spend cap below works the same.

#### Without a decision model

A language model on the `decisions` path replaces the decision model everywhere it would run, so a deployment can run on OpenAI alone:

```sh
OPENAI_API_KEY=...
MEMORY_MODEL_OVERRIDES='{
  "boundary-extraction": {"modelId": "openai:gpt-6-luna"},
  "memo:classifier": {"modelId": "openai:gpt-6-luna"},
  "memo:memorizer": {"modelId": "openai:gpt-6-luna"},
  "memo:reranker": {"modelId": "openai:gpt-6-luna"},
  "search:expansion": {"modelId": "openai:gpt-6-luna"},
  "search:refine": {"modelId": "openai:gpt-6-luna"},
  "decisions": {"modelId": "openai:gpt-6-luna"},
  "embedding": {"modelId": "openai:text-embedding-3-small"}
}'
```

With a language model there:

- Placing messages always runs on the `boundary-extraction` model, and judging memos on the `memo:classifier` model.
- Recall scoring and message search scoring ask the `decisions` model for one whole rung per candidate, on the ladder the decision model answers. The relevance cutoffs were tuned on the decision model, which can also land between rungs, and have not been re-tuned for a language model.
- Message search scoring stops after 8 seconds and recall scoring after 4 seconds. A timeout or a failed call leaves the results unscored: message search returns its candidates unfiltered, and recall answers `unscored` with no memos. Measured on direct `openai:gpt-6-luna`: 2.8 to 3.8 seconds for 60 search candidates of 600 characters, about 2 seconds for 30 memos.
- A scoring call over 60 candidates costs about $0.0012 on `gpt-6-luna`, against about $0.0004 for the decision model. Only a repeat of the same query over the same candidates hits OpenAI's prompt cache.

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

## Sign in with `memory connect`

With `MEMORY_PUBLIC_URL` and `SIGN_IN_URL` both set, people get their own personal key without an operator running `setup:personal-key`. With neither set, every sign-in route answers 404 `CONNECT_NOT_CONFIGURED`. Both must be https; plain http is allowed only for `localhost` and `127.0.0.1`.

`memory` ships from `@threahq/cli` 0.4.0, `memory messages` from 0.4.1, and `memory skill install` from 0.4.2. To run a newer version than npm has, use a checkout: `bun packages/cli/src/memory-cli.ts <command>`.

```sh
npx -y -p @threahq/cli memory connect --url https://memory.example.com
```

1. The CLI asks `POST /api/oauth/device_authorization` for a code pair, prints the link and the code, and polls `POST /api/oauth/token`.
2. The person opens `/connect?code=…`. The page shows the code and the device's host name and says to continue only if the code matches the terminal. Continuing binds the grant to this browser with a cookie and sends it to `SIGN_IN_URL?link=<token>`.
3. The identity integration signs the person in (the bridge runs its Slack install) and calls `POST /api/ingest/v1/vouch` with its integration key. Memory resolves the external user in the key's own workspace and source, refuses guests, external and deactivated users (denying the grant), and answers with a `finishUrl`.
4. The integration redirects the browser to `finishUrl`. Memory approves the grant only if the browser still holds the cookie from step 2. Any other browser that opens `finishUrl` denies the grant instead: the link is spent, the CLI's poll gets `access_denied`, and the person runs `memory connect` again.
5. The CLI's next poll gets a `mem_pk_` key, its workspace and user, and writes `~/.threa/memory.json` with mode 0600. It then revokes the key the file held before with `DELETE /keys/current`; if that fails, it warns and the old key stays valid.

A grant lasts 15 minutes and yields one key. The device code, the link token, the browser cookie and the finish nonce are stored only as SHA-256 hashes. The key row records the grant (`device_authorization_id`) and the integration key that vouched (`vouched_by_key_id`), so keys minted through a leaked integration key can be found after rotating it.

The vouch contract, for an identity integration. The Slack bridge is the one that ships: point `SIGN_IN_URL` at its `<BRIDGE_PUBLIC_URL>/slack/connect` (`docs/bridge/runbook.md`).

- Its sign-in page receives the link token as the `link` query parameter and keeps it server-side across its own sign-in.
- After sign-in it calls `POST /api/ingest/v1/vouch` with `Authorization: Bearer mem_ik_…` and the JSON body `{ "linkToken", "externalUserId", "externalTeamId" }`, the user's ids at the source (for Slack, the user and team ids).
- `200 { "finishUrl" }`: redirect the browser to `finishUrl` with a 302 or 303. It is always on `MEMORY_PUBLIC_URL`'s origin; refuse anything else.
- `403 USER_NOT_ELIGIBLE`: the user is not ingested in this workspace, or is a guest, external or deactivated. Show that they cannot get a key. The grant is denied and the link spent, so the CLI's poll gets `access_denied` and stops.
- `404 NOT_FOUND`: the link is unknown, already used or expired. Tell them to run `memory connect` again.
- `400 VALIDATION_ERROR` for a malformed body; `401` for a bad key.

Cookies are named `__Host-mem_csrf` and `__Host-mem_connect_<grant id>`, one binding cookie per confirmed grant so one browser can finish several sign-ins, and are `Secure` when `MEMORY_PUBLIC_URL` is https; on a plain-http localhost origin they drop the prefix and the `Secure` flag. The pages carry no script, and their CSP is `default-src 'none'; style-src 'unsafe-inline'; form-action 'self'`.

The OAuth routes allow 300 requests a minute and the pages 20 a minute per client address. The service trusts one proxy hop (`trust proxy 1`: Railway's edge, Cloud Run's front end, or the reverse proxy in front of the compose stack), so the client address is the last `X-Forwarded-For` entry. Behind more than one proxy that setting must change, or every client shares the proxy's address.

Residual risk: someone can send a person their own code and link, and if that person signs in anyway, the sender's device gets the person's key. The confirm page showing the code and host is the only defence, as in every device grant (RFC 8628 §5.4).

## Query memos

The `memory` command in `@threahq/cli` is the client for these routes, and `memory mcp serve` gives an agent the same queries as MCP tools. `packages/cli/README.md` covers its config file and the MCP setup.

```sh
export MEMORY_BASE_URL=http://localhost:3030 MEMORY_API_KEY=mem_pk_… MEMORY_WORKSPACE_ID=ws_…
npx -y -p @threahq/cli memory whoami
npx -y -p @threahq/cli memory search "offsite budget"
npx -y -p @threahq/cli memory get memo_…        # source messages with their permalinks
npx -y -p @threahq/cli memory recall "what is the offsite budget?"
npx -y -p @threahq/cli memory list --mine      # action items the key's user owes
npx -y -p @threahq/cli memory channels --off   # containers memory is off for
```

Every memo in a response carries `ownerUserId` and `dueAt` (ISO-8601). They are set only on an `action_item` whose conversation made the owner or due date clear, and are null otherwise. The owner is always one of the conversation's participants, which on the memory service includes authors from other organizations in a shared channel. Each search result, memo detail and recalled memo also carries `owner`, `{ id, name }` for an owner the service can name, null otherwise. `POST /memos/search` takes `ownerUserId` to keep only that person's action items, still limited to the channels the caller can read. `--mine` sends the caller's own id, read from `GET /me`.

From a checkout, `bun packages/cli/src/memory-cli.ts` runs the same command. The routes take plain HTTP too:

```sh
curl -X POST "$MEMORY_BASE_URL/api/v1/workspaces/$MEMORY_WORKSPACE_ID/memos/search" \
  -H "Authorization: Bearer $MEMORY_API_KEY" -H "Content-Type: application/json" \
  -d '{"query":"offsite budget"}'
```

## Search messages

`POST /search` searches the messages themselves, in every container and thread the user can read. It runs the same search as Threa's search page, from the same code in `packages/memory`: keyword and semantic search fused, relevance scoring of the candidates, whole conversations whose topic matches, memos near the query, and the hits grouped into conversations. `memory messages <query>` and the MCP tool `search_messages` are its clients.

```sh
curl -X POST "$MEMORY_BASE_URL/api/v1/workspaces/$MEMORY_WORKSPACE_ID/search" \
  -H "Authorization: Bearer $MEMORY_API_KEY" -H "Content-Type: application/json" \
  -d '{"query":"offsite budget","limit":10}'
```

The body takes `query`, `phrases` (literal phrases every hit must contain), `from` (an author's user id), `type` (stream types), `before` and `after` (ISO-8601), `exact` (a literal substring match instead of keyword and semantic search), `limit` (up to 100, default 20), `deep` and `refine`. `deep: true` rewrites the query into up to 3 alternative phrasings and searches each. `refine` is a list of plain-language refinements, oldest first, applied by one model call over the grouped results. `with`, `in` and `status` are a 400 `UNSUPPORTED_FILTER`.

The response is `{ results, clusters, memos, refine, semantic }`:

- `results` is the ranked list of message hits. Each carries `id`, `streamId`, `content`, `authorId`, `authorType`, `createdAt`, `rank` and the rest of Threa's search hit, plus `authorName`, `stream` (`{ id, type, name }`), `rootStream` (the channel a thread hangs under, null when the hit is not in a thread; a thread's own `name` is null) and `permalink`, the link to the message in its source (null when the source gave none).
- `clusters` holds the same hits grouped by conversation, each with its `conversation` (topic, summary, message count) or null for a hit outside one, and the ids of the memos that landed on it.
- `memos` are memos near the query, in the same shape as `POST /memos/search`.
- `refine` is null when no refinement was asked for. `applied: false` means the refinement call failed and the lists are unrefined; `note` is the model's one-line account of the refinement, when it gave one.
- `semantic` says whether the search matched by meaning. `applied`: it did. `not_requested`: there was nothing to match by meaning (`exact`, no query text, or no container the user can read). `ai_budget_spent`: the spend cap refused the query embedding, so the answer is keyword only. `embedding_failed`: the embedding call failed for another reason, and the answer is keyword only.

A budget that runs out between the query embedding and the relevance scoring answers 429 `AI_BUDGET_SPENT`. A refused query rewrite under `deep` falls back to the original query and is only logged.

No search stage is behind a feature flag. Every query with text that is not `exact` runs hybrid search and relevance scoring; the conversation leg, the memo leg and the grouping always run; `deep` and `refine` run when the request asks for them. Threa's one search flag, `searchQueryLog`, gates its query log, which the memory service does not have.

Messages are indexed as they arrive: an embedding when a message is created and again when it is placed in a conversation (queue `embedding.generate`), and a `search_config` (the text search language) on insert and edit. Editing a message does not re-embed it, the same as Threa.

The first deploy of this search changes `messages` in one migration: it adds the generated `search_vector` column and its GIN index, which rewrites the table under an exclusive lock, so ingest writes wait until it finishes. Check the table first, read-only: `SELECT count(*), pg_size_pretty(pg_total_relation_size('messages')) FROM messages`. Above about 5 million rows, plan for the lock. A second migration enqueues two backfills per workspace with messages, `message-search-config` and `message-embeddings-context`, which start 15 minutes after the deploy and fill in the language and the embedding of every message stored before it.

Not included: the `in:`, `with:` and `status:` filters, attachment search, and a query log.

## Channels and the memory switch

Every container has a memory state, `auto` or `off`. A person lists the containers they can access with `GET /channels` and switches one with `PATCH /channels/:id` and the body `{ "memoryMode": "off" }` or `{ "memoryMode": "auto" }`; `memory channels`, `memory channels off <ref>` and `memory channels on <ref>` do the same from the CLI. Each row has `id`, `kind` (`channel`, `dm` or `group_dm`), `name`, `visibility`, `external`, `memoryMode`, and `memberNames`, the other members' names (up to 8) for a DM or group DM. A container the person cannot access is a 404 `NOT_FOUND`, the same as one that does not exist. Anyone with access to a container may switch it for the whole workspace.

A container shared with another organization (`external: true` on `container.upsert`) starts off: when it is first ingested, and when an upsert turns it from not external to external. Turning it on afterwards sticks; later upserts of it leave the state alone.

While a container is off, memory stores no new message from it or its threads and the upsert is rejected `container_off`. A switch to off waits for an ingest batch that is already writing to the container, so nothing is stored after the switch has answered. Deletes still apply. Memos and messages captured before it went off stay and are still found by search and recall. Off is a pause: turning the container on again resumes it, and the integration then reads what was posted while it was off (the bridge does so on its next reconcile pass).

For integration authors:

- `container.upsert` requires `external`, a boolean: true when the container is shared with people outside the source's own organization.
- A `message.upsert` into an off container is rejected `container_off`. Do not retry it, and stop reading the container while it is off. Once the off list no longer names the container, read what was posted while it was off, that message included.
- `GET /api/ingest/v1/containers/off` with the integration key answers `{ "externalIds": [...] }`, the containers of this key's workspace and source that are off or hidden. Ask it before reading a source's history, and read nothing from a container it names.

## Hiding and deleting a container

A source takes a container out of memory in two steps. The Slack bridge uses them for a channel taken off its allowlist: hidden at once, deleted 24 hours later (see `docs/bridge/runbook.md`).

`container.hidden.set` with `hidden: true` hides the container and its threads from every reader: message search, memo search and lists, recall, `GET /memos/:id`, `GET /channels`. Memos from the container, and memos that list it among their source streams, are hidden too. A memo from another container that cites one of its messages stays visible until the purge; the extraction pipeline does not write memos like that. Memory stores no new message for it (`container_off`), lists it as off, and starts no extraction from it. Nothing is deleted, and `hidden: false` restores all of it. The op carries a `version`; an op whose version is not newer than the last one applied is `stale`.

`container.purge` deletes the container in one transaction: the container, its threads, their messages and embeddings, their conversations, every memo citing any of their messages or conversations (mixed memos included), their extraction state, members, the source's refs for all of them, and the outbox events about them, which carry message text. It runs after the batch's deletes. Purging a container memory does not have, or one already purged, is `applied`. A later `container.upsert` with the same external id creates a new, empty container. A worker already holding one of the deleted events finds nothing and finishes.

Work memory started before a hide, such as an extraction already calling the model, may still finish. What it writes is hidden with the rest, and a purge removes it. Extraction and message embeddings skipped while a container was hidden are not run again when it is shown.

## Deploy on Railway

The service is built from `Dockerfile.memory`; `apps/memory/railway.toml` sets the Dockerfile, watch paths and `healthcheckPath = "/readyz"`. For Google Cloud (Cloud Run and Cloud SQL), with the Slack bridge, see `docs/memory/gcp.md`.

1. Add a Postgres 17 database with pgvector (the `pgvector/pgvector:pg17` image or Railway's pgvector template). The service needs its own database; it does not share Threa's.
2. Add a service from this repository with config path `apps/memory/railway.toml`.
3. Set `DATABASE_URL` to the database's private URL and `OPENROUTER_API_KEY`, or the direct keys and overrides in [Without OpenRouter](#without-openrouter). Set `MEMORY_AI_DAILY_BUDGET_USD` before the first backfill.
4. Deploy. The first boot runs every migration; `/readyz` turns green once the database answers.
5. Run `setup:workspace` against the database (from a Railway shell or with its public URL) and give the integration key to the source.
6. To let people sign in with `memory connect`, set `MEMORY_PUBLIC_URL` to the service's public domain and `SIGN_IN_URL` to the identity integration's sign-in page. Before launch, run one sign-in by hand in Chrome and in Safari: the binding cookie must survive the round trip through the identity provider.

## Database extensions

The memory migration runs `CREATE EXTENSION IF NOT EXISTS vector`, so the server must ship pgvector and the role must be allowed to create the extension, or the extension must already exist. The service's schema does not use `pg_trgm`; Threa's backend does, for user search.

## When memos do not appear

Memos are not immediate. A stream's changed conversations are classified once the stream has been quiet for 30 seconds, and at least every 5 minutes while it stays busy. A conversation the classifier judges not worth keeping, such as a discussion that has not landed yet, writes nothing and is asked again when a message is added.

Check, in order:

1. **The ingest response.** Every op has a result: `applied`, `stale` or `rejected` with a code. `stale` means the op's version is not newer than what is stored, which is expected on a replay. An upsert for a deleted message is always `stale`: a delete is final and a deleted message cannot be restored, whatever the upsert's version. A delete applies whatever its own version, so it lands even after a newer edit; a second delete of the same message is `stale`. A delete wipes the message's text and embedding, and the text its `message:created` event carried. Memos and conversation summaries already written from the message stay. The rejection codes:
   - `unknown_container`: the message or members snapshot names a container that has not been ingested, in this batch or an earlier one.
   - `unknown_author`: the message's author, or the user in `user.revoke_keys`, has not been ingested, or their external id is linked in more than one team.
   - `unknown_member`: a members snapshot names a user that has not been ingested.
   - `order_key_conflict`: a new message's `orderKey` is already held by another message in the same container or thread.
   - `placement_changed`: an upsert names a different container or thread parent than the stored one, for a message already stored or for a reply whose thread already hangs under another container. Messages and threads do not move.
   - `container_off`: memory is off for the message's container, or the container is hidden. See [Channels and the memory switch](#channels-and-the-memory-switch) and [Hiding and deleting a container](#hiding-and-deleting-a-container).

   A body that fails validation is a 400 `VALIDATION_ERROR` and applies nothing; `details` names each failing op by index and field. A body that is not JSON is a 400 `INVALID_PAYLOAD`, and a batch over 5 MB is a 413 `PAYLOAD_TOO_LARGE`; neither applies anything.

   A message with so many unclosed `[` that parsing it would stall the service is stored as plain text: its formatting is dropped and its mentions stay unresolved. The service logs a warning with the message's external id when it does this.

2. **Who wrote it.** Only top-level messages from user authors start boundary extraction. Thread replies and bot authors join a conversation but make no extraction call of their own.
3. **The queue.** Look in `queue_messages` for the workspace: jobs on `boundary.extract`, `memo.batch-process`, `conversation-embedding.generate` or `embedding.generate` (message embeddings, for message search) with `dlq_at` set have failed for good, and their `last_error` says why. A job with `process_after` at the next UTC midnight was deferred by the spend cap.
4. **The pending items.** `memo_pending_items` rows without `processed_at` are conversations waiting for their stream's next batch, at most 5 minutes away.
5. **Access.** Search, recall and get only return memos whose every source container the user can read. A user who is not a member of a private container does not see its memos, and gets 404 on them. Nobody sees the memos of a hidden container: `SELECT external_id, hidden_at FROM ingest_refs WHERE workspace_id = '…' AND hidden_at IS NOT NULL` lists them.

## Cost

The cost comes from four kinds of model call:

- One boundary-extraction call per top-level user message. A 30-day backfill of a busy workspace is thousands of calls.
- One classification per batch for each conversation whose content changed since it was last asked, and memorizing for those judged worth keeping.
- One embedding per memo and per conversation.
- Two embeddings per message, for message search: one when it is created and one when it is placed in a conversation.
- Per memo query: an embedding of the search text, a reranking call in the search modes that rerank, and a scoring call per recall.
- Per message search: an embedding of the query, and a relevance-scoring call over up to 60 candidates. `deep` adds a rewrite call, and scoring still covers up to 60 candidates; `refine` adds one call over the grouped results.

Message search, at the default models (`text-embedding-3-small` at $0.02 per million tokens, `typesafe/jev-1.13` for scoring, `gpt-6-luna` for the rewrite and refine):

- Ingest: about $0.01 per 1,000 typical messages (two embeddings of about 250 tokens each), at most about $0.10 per 1,000 when every message hits the embedding text's length caps.
- The one-off backfill of messages stored before search: about $0.005 per 1,000 messages.
- A plain query: about $0.0004, almost all of it the scoring call over about 10,000 tokens.
- `deep`: about $0.00006 more (the rewrite).
- `refine`: about $0.0007 more.
- Worst case: about $0.0012 per query, and a personal key makes at most 30 queries a minute.

All defaults are low-cost models; `docs/model-reference.md` lists their prices. `ai_daily_spend` holds the recorded spend per workspace per UTC day. Set `MEMORY_AI_DAILY_BUDGET_USD` before a large backfill.

Each person gets 30 requests a minute across the `/api/v1/workspaces/…` routes, shared by all their personal keys; past that they answer 429 until the minute is up.
