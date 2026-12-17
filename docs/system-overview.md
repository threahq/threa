# System Overview

How Threa's services are composed, how they talk, and where each one runs. Routes, endpoints and stacks live in the code; this map carries what the code doesn't show in one place.

## Service Map

```
                           app.threa.io                          admin.threa.io
                                |                                      |
                     +----------+----------+               +-----------+-----------+
                     |                     |               |                       |
                 /api/*              everything else    /api/*                everything else
                     |                     |               |                       |
           +---------v----------+   +------v-------+ +-----v------------+   +------v---------+
           | Workspace Router   |   |   Frontend   | | Backoffice Router|   |   Backoffice   |
           | (Cloudflare Worker)|   | (CF Pages)   | | (Cloudflare Wkr) |   | (CF Pages)     |
           +---------+----------+   +--------------+ +-----+------------+   +----------------+
                     |                                     |
          +----------+----------+                          |
          |                     |                          |
   global routes          /api/workspaces/:id/*            |
   (auth, workspace       (region-scoped)                  |
    list/create, ...)          |                           |
          |              region lookup            /api/backoffice/*
          |              (CF KV cache)                     |
          |                    |                           |
   +------v-------+    +------v-------+                    |
   | Control Plane |<--+--------------|--------------------+
   | (Railway)     |    |   Backend    |<---- Enclave (pulls E2E turns)
   +------+--------+    | (Railway)    |
          |             +------+-------+
          |                    |
          |  +--------+       |
          +->| Pg (CP)|       +----> PostgreSQL (regional)
          |  +--------+       +----> AWS S3 (regional)
          |                   +----> OpenRouter (AI)
          +----> Cloudflare KV
          +----> WorkOS (auth)

    wss://ws-eu.threa.io --------> Backend (direct WebSocket)
    threa.io ---------------------> Public Site (CF Pages)
```

All browser traffic for the app hits `app.threa.io`. A Cloudflare Workers route claims `/api/*` for the workspace router; everything else falls through to Pages. The router sends global routes (auth, workspace list and creation, regions, accounts, invitations, integration callbacks) to the control plane, answers `/api/workspaces/:id/config` itself with `{ region, wsUrl }`, and proxies every other `/api/workspaces/:id/*` request, plus the public API's `/api/v1/workspaces/:id/*`, to the workspace's regional backend. `apps/workspace-router/src/index.ts` owns the exact table.

**WebSockets bypass the router.** The frontend fetches `/api/workspaces/:id/config` for the regional WebSocket URL (e.g. `wss://ws-eu.threa.io`) and connects to the backend directly.

**Region resolution:** the router extracts `workspaceId`, checks an in-isolate cache, then the `WORKSPACE_REGIONS` KV namespace, and on a miss calls the control plane's `GET /internal/workspaces/:id/region` and caches the answer.

## Deploy targets

Cloudflare deploys run from `.github/workflows/deploy-cloudflare.yml`, triggered by a successful `CI` run on `main` (gated on the run still being main's tip) and using CI's built frontend artifact. Railway services autodeploy from `main` on their own, limited by each `railway.toml`'s `watchPatterns`. Out-of-band setup (DNS, route bindings, secrets, env values, rollback): `docs/deployment.md`.

| App                      | Runs on                                                                | What it is                                                                                       |
| ------------------------ | ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `apps/frontend`          | Cloudflare Pages `threa-frontend`, `app.threa.io`                      | React SPA. Every bootstrap field is stored in IndexedDB and kept live by socket events (INV-72). |
| `apps/backoffice`        | Cloudflare Pages `threa-backoffice`, `admin.threa.io`                  | Platform-admin SPA: workspace registry, workspace-owner invitations                              |
| `apps/workspace-router`  | Cloudflare Worker, `app.threa.io/api/*`                                | Edge router to the control plane or the regional backend                                         |
| `apps/backoffice-router` | Cloudflare Worker, `admin.threa.io/*`                                  | Same-origin proxy for the backoffice                                                             |
| `apps/public-site`       | Cloudflare Pages `threa-public-site`, `threa.io`                       | Static Astro marketing site and developer docs                                                   |
| `apps/control-plane`     | Railway, `Dockerfile.control-plane`                                    | Global auth, workspace creation, region assignment, KV sync                                      |
| `apps/backend`           | Railway (one per region), `Dockerfile.backend`                         | Regional API, Socket.io, outbox dispatcher, job queue workers                                    |
| `apps/enclave`           | Railway, `Dockerfile.enclave` (runs on Node)                           | AI loop for end-to-end encrypted scratchpads                                                     |
| `apps/db-read-proxy`     | Railway, `Dockerfile.db-read-proxy`                                    | HTTPS, SELECT-only path to the production database for sessions without TCP egress               |
| `apps/memory`            | Operator-run; Threa runs no instance. `Dockerfile.memory`              | Standalone GAM engine                                                                            |
| `apps/bridge`            | Operator-run, one replica; Threa runs no instance. `Dockerfile.bridge` | Slack-to-memory ingest                                                                           |
| `apps/postgres`          | Railway, `Dockerfile.postgres`                                         | Infra stub: the Postgres 17 + pgvector service image                                             |
| `apps/pg-cache-drop`     | Railway cron, `Dockerfile.pg-cache-drop`                               | Infra stub: drops Postgres's cold page cache                                                     |

## Packages

| Package                   | What it is                                                                 |
| ------------------------- | -------------------------------------------------------------------------- |
| `packages/types`          | Shared domain types and API contracts                                      |
| `packages/prosemirror`    | Editor document model and the markdown wire format                         |
| `packages/backend-common` | Shared backend infra: DB pools, auth, outbox, queue, middleware, ids       |
| `packages/record`         | Stream, message and member tables and the access rules memory reads        |
| `packages/memory`         | GAM engine: conversations, memos, recall, memory schema                    |
| `packages/agent-runtime`  | Agent loop, tools and the AI wrapper (`src/ai/ai.ts`), shared with enclave |
| `packages/crypto`         | E2EE primitives: HPKE, envelopes, stream keys                              |
| `packages/cli`            | Published `@threahq/cli`: the `threa` CLI and MCP server                   |
| `packages/user-guide`     | User guide content for the public site and the backend                     |

The npm scope is `@threahq`. Only packages `publish-npm.yml` lists are publishable; a published package is not private and imports only published `@threahq` packages it declares (`check:package-scopes`).

## Services

### Frontend

Talks to the workspace router by relative fetch (`/api/...`, cookie auth) and to the regional backend over WebSocket. There is no configurable API base URL: production relies on the router handling `/api/*`, dev on the Vite proxy.

### Backoffice and its router

The backoffice has no regional backend and no workspace-router hop; it talks only to the control plane, through the backoffice router. TanStack Query is its only server state: no IndexedDB, no sockets. Page conventions: the main app's editorial vocabulary (uppercase eyebrow labels, `divide-y border-y` rows with left-border hover accents, one `max-w-5xl` content width), and two-step destructive actions (the account menu opens before sign-out; a confirm dialog opens before an invitation revoke).

**Why a router instead of binding Pages to `admin.threa.io`:** same-origin proxying lands the WorkOS session cookie on `admin.threa.io` with no cross-site `SameSite` trouble, and the control plane can pick a per-host WorkOS redirect URI from the forwarded host. Both routers trust only `CF-Connecting-IP`, strip client-supplied `X-Forwarded-For` (rate-limit bypass), and set `X-Threa-Host`. The control plane reads `X-Threa-Host`, not `X-Forwarded-Host`, because Railway's edge overwrites the latter (see `WORKOS_DEDICATED_REDIRECT_HOSTS` in `docs/deployment.md`).

### Control Plane

Owns what must be global: WorkOS authentication, workspace records and creation, region assignment, invitation shadows and workspace-to-region KV sync. Its database is `control_plane` on the shared Railway Postgres. It and the regional backends keep invitations, memberships, feature flags, platform-admin state and tier in sync over each other's `/internal/*` endpoints.

**Workspace creation:**

1. `POST /api/workspaces` with a name and region. The control plane requires an accepted WorkOS invitation with no organization; the backoffice sends that app-level invite. One sent by hand from the WorkOS dashboard must not pick an organization, or it won't satisfy the gate.
2. The control plane stores the workspace record.
3. An outbox event runs `provisionRegional`, calling the regional backend's `POST /internal/workspaces`.
4. An outbox event runs `syncToKv`, writing the workspace-to-region mapping to Cloudflare KV.

### Backend

The regional application server: messaging, streams, agents, search, memos, files and real-time delivery. Postgres 17 + pgvector holds domain data, the event log (`stream_events`, with `messages` as its projection), the job queue and the outbox; S3 holds uploads; OpenRouter is the model gateway; WorkOS validates session cookies. It runs `packages/memory` (the GAM engine) in-process, whose migrations run alongside its own; memory reads streams, messages, members and access through `packages/record`.

Four Postgres pools per instance: main (30), listen (12) so held LISTEN connections can't starve transactions, realtime (8) so a saturated main pool can't delay broadcast and push delivery, and owner (1), which runs migrations and partition DDL as the login role. Each main or realtime checkout switches its connection to the caller's database scope (INV-73): `threa_app` bound to one workspace under row-level security, or `threa_system`, which bypasses the policies. `DATABASE_POOL_MAX`, `DATABASE_LISTEN_POOL_MAX` and `DATABASE_REALTIME_POOL_MAX` override the sizes. `DATABASE_RLS=off` makes main and realtime plain pools on the login role, so the policies don't apply. Every connection from a `backend-common` pool starts with `jit=off`, in every service: on our workload, compiling a statement costs more than running it.

### Enclave

Runs the agent loop for end-to-end encrypted scratchpads. It holds no database credentials and has no inbound content routes: it registers an instance key with the backend, heartbeats, and pulls encrypted turns from `POST <backend>/internal/enclave-runtimes/claims`, decrypting in memory and sealing replies back. Runs on Node because Bun's WebCrypto lacks X25519 `deriveBits`. Details: `apps/enclave/README.md`.

### Memory Service

The GAM engine run on its own, outside Threa. A source such as the Slack bridge pushes authors, containers, members and messages to its ingest API; people query memos and messages through personal keys from `memory connect`. Own Postgres 17 + pgvector database, with the same workspace row-level security as the backend (INV-73). Setup, environment and failure modes: `docs/memory/runbook.md`; Google Cloud: `docs/memory/gcp.md`.

### Slack Bridge

Copies one Slack workspace into the memory service. Full members install the Slack app with their own user token; guest, external and deactivated accounts are refused. It receives events over Socket Mode or the Events API, reads history with installers' tokens, and never reads DMs or writes to Slack. One replica, because Slack rate limits are paced in process. Setup and failure modes: `docs/bridge/runbook.md`.

## Inter-Service Authentication

Services authenticate to each other with a shared `INTERNAL_API_KEY` in the `X-Internal-API-Key` header. User auth is the `wos_session` WorkOS cookie on `.threa.io`, valid across app subdomains.

```
Browser -> Workspace Router:    Cookie (`wos_session`)
Browser -> Backoffice Router:   Cookie (`wos_session`)
Workspace Router -> Control Plane:   Cookie passthrough + INTERNAL_API_KEY (for /internal/*)
Workspace Router -> Backend:         Cookie passthrough
Backoffice Router -> Control Plane:  Cookie passthrough + X-Threa-Host (for per-host WorkOS redirect; survives Railway)
Control Plane -> Backend:            INTERNAL_API_KEY
Backend -> Control Plane:            INTERNAL_API_KEY
Browser -> Backend (WebSocket):      Cookie (`wos_session`)
```

## Multi-Region

Only `eu-north-1` is active, but each region is meant to get its own backend, Postgres and S3 bucket. The control plane is global and assigns a region at workspace creation; the router resolves it at the edge; WebSockets go straight to the regional backend. `infra/aws/` defines per-region S3 (the `us-east-1` module is commented out).
