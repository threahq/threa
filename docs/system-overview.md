# System Overview

High-level view of how Threa's services are composed, how they communicate, and what infrastructure each depends on.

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
    /api/auth/*           /api/workspaces/:id/*            |
    /api/workspaces       (region-scoped)                  |
    /api/regions               |                           |
          |              region lookup            /api/backoffice/*
          |              (CF KV cache)                     |
          |                    |                           |
   +------v-------+    +------v-------+                    |
   | Control Plane |<--+--------------|--------------------+
   | (Railway)     |    |   Backend    |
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
```

### Request Routing

All browser traffic hits `app.threa.io`. Cloudflare Workers Routes claim `/api/*` and forward to the workspace router; everything else falls through to Cloudflare Pages (the frontend SPA).

The workspace router inspects the path to decide the destination:

| Pattern                      | Destination                                |
| ---------------------------- | ------------------------------------------ |
| `/api/auth/*`                | Control plane                              |
| `GET/POST /api/workspaces`   | Control plane                              |
| `/api/regions`               | Control plane                              |
| `/api/workspaces/:id/config` | Responds directly with `{ region, wsUrl }` |
| `/api/workspaces/:id/*`      | Regional backend (region resolved via KV)  |

WebSocket connections bypass the router entirely. The frontend fetches `/api/workspaces/:id/config` to get the regional WebSocket URL (e.g. `wss://ws-eu.threa.io`), then connects directly.

---

## Frontend

**What:** React 19 SPA — the user interface for the main application.

**Deployed on:** Cloudflare Pages (`threa-frontend` project) at `app.threa.io`.

**Deploy trigger:** Automatic on push to `main` via `.github/workflows/deploy-cloudflare.yml` (job: `deploy-frontend`).

**Key infrastructure dependencies:**

- Cloudflare Pages (static hosting + SPA routing via `_redirects`)

**Talks to:**

- Workspace router via relative fetch (`/api/...`, cookie auth)
- Regional backend directly via WebSocket (`wss://ws-eu.threa.io`, cookie auth)

**Stack:** React 19, Vite 6, TailwindCSS, Shadcn UI (Radix), TanStack Query v5, TipTap v3 (editor), socket.io-client, Dexie (IndexedDB for offline drafts).

**Key patterns:**

- Reactive reads observe the query cache (`useQuery` with `enabled: false`, `staleTime: Infinity`), never `queryClient.getQueryData()` in render
- Subscribe-then-bootstrap for real-time data; re-bootstraps on socket reconnect (INV-53)
- No configurable API base URL — relies on the workspace router handling `/api/*` in production, Vite proxy in dev

---

## Backoffice

**What:** Internal platform-admin SPA — workspace registry browser, workspace owner invitation manager, and the eventual home of any future operator-only tooling (billing, audits, support). Gated to platform admins only.

**Deployed on:** Cloudflare Pages (`threa-backoffice`) at `admin.threa.io`.

**Deploy trigger:** Automatic on push to `main` via `.github/workflows/deploy-cloudflare.yml` (job: `deploy-backoffice`).

**Key infrastructure dependencies:**

- Cloudflare Pages (static hosting)

**Talks to:**

- Backoffice router via relative fetch (`/api/...`, cookie auth) — backoffice has no regional backend, no workspace-router hop, only the control-plane

**Stack:** React 19, Vite 6, TailwindCSS, Shadcn UI primitives (button/card/input/label/badge/alert-dialog/drawer/dropdown-menu), TanStack Query v5, react-router-dom 7, vaul (mobile drawers).

**Key patterns:**

- TanStack Query is the single source of truth for server state — no IndexedDB, no offline story, no socket subscriptions
- Editorial design vocabulary mirroring the main app: uppercase eyebrow labels per section, `divide-y border-y` row containers with left-border hover accents, single `max-w-5xl` content width
- Responsive dialogs (`<ResponsiveAlertDialog>`) switch between Radix `AlertDialog` on desktop and vaul `Drawer` on mobile via a single context-driven mode read
- Two-step destructive interactions: account menu opens before sign-out, confirm dialog opens before invitation revoke

---

## Workspace Router

**What:** Thin edge routing layer that delegates API requests to the correct regional backend or the control plane.

**Deployed on:** Cloudflare Workers at `app.threa.io/api/*`.

**Deploy trigger:** Automatic on push to `main` via `.github/workflows/deploy-cloudflare.yml` (job: `deploy-workspace-router`).

**Key infrastructure dependencies:**

- Cloudflare KV (`WORKSPACE_REGIONS` namespace) — caches workspace-to-region mappings

**Talks to:**

- Control plane (auth routes, workspace list/create, region resolution on KV cache miss)
- Regional backend (workspace-scoped API requests)

**How region resolution works:**

1. Extract `workspaceId` from URL path
2. Check Cloudflare KV for cached `workspaceId -> region` mapping
3. On cache miss: call control plane at `GET /internal/workspaces/:id/region`, cache result in KV
4. Proxy the request to the resolved region's backend URL

**Auth forwarding:** Passes through the browser's `Cookie` header (`wos_session`) and all standard headers. The downstream service validates the session.

**Inter-service auth:** Uses `INTERNAL_API_KEY` in a custom header (`X-Internal-API-Key`) when calling the control plane's internal endpoints.

---

## Backoffice Router

**What:** Tiny edge routing layer that fronts the backoffice. Independent of the workspace router so the backoffice doesn't inherit any workspace-routing concerns.

**Deployed on:** Cloudflare Workers at `admin.threa.io/*` (`backoffice-router`). The route binding is declared in `apps/backoffice-router/wrangler.production.toml`.

**Deploy trigger:** Automatic on push to `main` via `.github/workflows/deploy-cloudflare.yml` (job: `deploy-backoffice-router`).

**Talks to:**

- Control plane (every `/api/*` request, plus `/test-auth-login*` in stub-auth dev)
- The backoffice CF Pages deployment (every other path, via the `PAGES_PROJECT` env var)

**What it routes:**

| Pattern             | Destination                          |
| ------------------- | ------------------------------------ |
| `/readyz`           | Returns 200 directly (router health) |
| `/api/*`            | Control plane                        |
| `/test-auth-login*` | Control plane (stub-auth dev only)   |
| Everything else     | `threa-backoffice.pages.dev`         |

**Security posture:** Mirrors the workspace router — trust only `CF-Connecting-IP`, strip client-supplied `X-Forwarded-For` to prevent rate-limit bypass on the control plane, set `X-Forwarded-Host`/`-Proto` plus the custom `X-Threa-Host` header so the control plane can build per-host redirect URIs. The control plane reads `X-Threa-Host` (not `X-Forwarded-Host`, which Railway's edge overwrites) — see `WORKOS_DEDICATED_REDIRECT_HOSTS` in `docs/deployment.md`.

**Why a router instead of binding the Pages project to `admin.threa.io` directly:** Same-origin proxying through the worker means the WorkOS session cookie lands on `admin.threa.io` directly with no `SameSite` cross-origin pain, and the control plane can use a per-host WorkOS redirect URI override based on the forwarded host header.

---

## Control Plane

**What:** Small, centralised server handling concerns that must be global: authentication, workspace creation, region assignment, invitation shadows, and workspace-to-region KV sync.

**Deployed on:** Railway (auto-deploy on push to `main`). Docker image from `Dockerfile.control-plane`.

**Deploy trigger:** Automatic on merge to `main`.

**Key infrastructure dependencies:**

- PostgreSQL (own `control_plane` database on the shared Railway Postgres instance) — stores workspace records and outbox
- WorkOS — OAuth/SSO authentication provider
- Cloudflare KV — writes workspace-to-region mappings so the router can resolve them at the edge

**Public endpoints (proxied through workspace router):**

- `GET /api/auth/login` — initiate WorkOS OAuth flow
- `ALL /api/auth/callback` — OAuth callback
- `GET /api/auth/logout` — clear session
- `GET /api/auth/me` — current user
- `GET /api/workspaces` — list user's workspaces
- `POST /api/workspaces` — create workspace (assigns region, triggers provisioning)
- `GET /api/regions` — available regions

**Public endpoints (proxied through backoffice router, gated by `requirePlatformAdmin`):**

- `GET /api/backoffice/me` — identity + `isPlatformAdmin` (auth only, lets the UI render a friendly 403)
- `GET /api/backoffice/config` — `{ workspaceAppBaseUrl, workosEnvironmentId }` for external link building
- `GET /api/backoffice/workspaces` — full registry list with member counts
- `GET /api/backoffice/workspaces/:id` — workspace + owner detail
- `GET /api/backoffice/workspace-owner-invitations` — invitations with accepted-invite → workspace ref resolution
- `POST /api/backoffice/workspace-owner-invitations` — send a new app-level WorkOS invitation
- `POST /api/backoffice/workspace-owner-invitations/:id/resend` — resend
- `POST /api/backoffice/workspace-owner-invitations/:id/revoke` — revoke

**Internal endpoints (called by workspace router and regional backend):**

- `GET /internal/workspaces/:id/region` — resolve workspace region (used by router on KV miss)
- `GET /internal/workspaces/:workspaceId/members/:workosUserId` — confirm membership (regional backend self-heals a missing `users` row when its DB drifted behind the control plane)
- `POST /internal/invitation-shadows` — create invitation shadow (called by backend)
- `PATCH /internal/invitation-shadows/:id` — update invitation shadow

**Workspace creation flow:**

1. User calls `POST /api/workspaces` with a name and selected region
2. Control plane stores workspace record in its database
3. Outbox event triggers `provisionRegional` — calls the regional backend's `POST /internal/workspaces`
4. Outbox event triggers `syncToKv` — writes the workspace-to-region mapping to Cloudflare KV

---

## Memory Service

**What:** The GAM engine (`packages/memory`) run on its own, outside Threa. A source such as a chat bridge pushes authors, containers, members and messages into it; people query the memos it extracts. It has no browser surface and no users of its own beyond what the source ingests.

**Deployed on:** wherever its operator runs it; Threa runs no instance. Docker image from `Dockerfile.memory`. On Railway, service config `apps/memory/railway.toml` and health check `/readyz`; on Google Cloud Run, `docs/memory/gcp.md`; locally, `docker-compose.memory.yml`.

**Deploy trigger:** On Railway, automatic on merge to `main` once the service exists; elsewhere, by its operator.

**Key infrastructure dependencies:**

- PostgreSQL 17 + pgvector (its own database, not Threa's) — record tables, memory tables, job queue, outbox, keys and ingest bookkeeping; migrations from `packages/backend-common`, `packages/record`, `packages/memory` and `apps/memory` run on boot
- AI providers: OpenRouter by default, or Anthropic, OpenAI and others directly through `MEMORY_MODEL_OVERRIDES`, with an optional daily spend cap

**Endpoints:**

- `POST /api/ingest/v1/batch` — apply ingest ops (integration key, one per workspace and source)
- `POST /api/ingest/v1/vouch` — a source vouches that a person signed in with it, approving their `memory connect` grant (integration key)
- `POST /api/oauth/device_authorization`, `POST /api/oauth/token` — `memory connect`'s device grant (RFC 8628); the token is a personal key
- `GET /connect`, `POST /connect`, `GET /connect/finish` — the browser pages that confirm a device code, hand off to the source's sign-in and finish in the browser that confirmed
- `GET /api/v1/workspaces/:workspaceId/me` — key identity (personal key)
- `POST /api/v1/workspaces/:workspaceId/memos/search`, `POST …/memos/recall`, `GET …/memos/:memoId` — memo queries in Threa's public API shape (personal key), limited to containers the user can read
- `POST /api/v1/workspaces/:workspaceId/search` — message search with the pipeline of Threa's search page (personal key), limited to containers the user can read; each hit carries its author, channel and permalink
- `GET /api/v1/workspaces/:workspaceId/conversations`, `GET …/conversations/:conversationId`: the conversations GAM grouped messages into, and one with its messages (personal key), limited to containers the user can read

Integration keys are minted with scripts; personal keys with a script or by `memory connect`. Setup, environment and failure modes: `docs/memory/runbook.md`.

---

## Slack Bridge

**What:** `apps/bridge` copies one Slack workspace into the memory service (untested on Enterprise Grid, see `docs/bridge/runbook.md`). Full members install the Slack app with their own user token; an install from a guest, external or deactivated account is refused. The bridge receives Slack events over Socket Mode or the Events API, reads history with the installers' tokens, and sends authors, channels, members, messages, edits and deletes to memory's ingest API. `SLACK_CHANNEL_ALLOWLIST` limits it to listed channels. Read-only on Slack, and never reads DMs.

**Deployed on:** wherever its operator runs it, always one replica (Slack rate limits are paced in process); Threa runs no instance. Docker image from `Dockerfile.bridge`, health check `/health`. On Railway, service config `apps/bridge/railway.toml`; on Google Cloud Run, `docs/memory/gcp.md`; locally, `docker-compose.memory.yml --profile bridge`.

**Deploy trigger:** On Railway, automatic on merge to `main` once the service exists; elsewhere, by its operator.

**Key infrastructure dependencies:**

- PostgreSQL 17 (its own database) — sealed user tokens, the Slack mirror, received events, history cursors, OAuth states, job queue; migrations from `packages/backend-common` and `apps/bridge` run on boot
- Slack Web API, and Socket Mode (`SLACK_APP_TOKEN`) or the Events API (`SLACK_SIGNING_SECRET`) for events
- Memory service — ingest API, with an integration key

**Endpoints:**

- `POST /slack/events` — Slack Events API (signed with the app's signing secret), when events arrive over HTTP rather than Socket Mode
- `GET /slack/install`, `GET /slack/oauth/callback` — a person installs their user token
- `GET /slack/connect` — a `memory connect` sign-in: installs the person's token, then vouches for them to memory

A 10-minute reconcile job heals events Slack failed to deliver; each install backfills 30 days. Setup, environment and failure modes: `docs/bridge/runbook.md`.

---

## Backend

**What:** Regional application server running core domain logic — messaging, streams, AI agents, search, memos, file processing, and real-time event delivery.

**Deployed on:** Railway (auto-deploy on push to `main`). Docker image from `Dockerfile.backend`.

**Deploy trigger:** Automatic on merge to `main`.

**Key infrastructure dependencies:**

- PostgreSQL 17 + pgvector (regional `railway` database) — all domain data, event sourcing, job queue, outbox
- AWS S3 (regional bucket, e.g. `eu-north-1`) — file uploads (avatars, attachments)
- OpenRouter — AI model gateway (routes to Anthropic, OpenAI, etc.)
- WorkOS — session cookie validation (shared auth with control plane)

**Talks to:**

- Control plane (create/update invitation shadows via internal endpoints)
- Frontend clients (HTTP API on port 8080 via Railway, WebSocket on `wss://ws-eu.threa.io`)

**Internal endpoints (called by control plane):**

- `POST /internal/workspaces` — provision a new workspace in this region
- `POST /internal/invitations/:id/accept` — accept an invitation
- `POST /internal/authz/memberships` — sync the `workspace_user_permissions` mirror (WorkOS membership fan-out)
- `POST /internal/feature-flags` — replace one user's feature-flag snapshot
- `POST /internal/platform-admin` — replace one user's platform-admin mirror row (gates backoffice links in the app)

**Key subsystems:**

| Subsystem               | What it does                                                                     |
| ----------------------- | -------------------------------------------------------------------------------- |
| Express HTTP API        | REST endpoints for all domain features, validated with Zod                       |
| Socket.io               | Real-time event delivery, room-based broadcasting, cookie auth                   |
| Outbox dispatcher       | PostgreSQL NOTIFY/LISTEN; fans out committed events to 14 handlers               |
| Job queue               | PostgreSQL-backed background processing (AI, embeddings, file processing)        |
| Event sourcing          | `stream_events` as append-only log, `messages` as read projection                |
| AI wrapper (`createAI`) | Unified interface over Vercel AI SDK + LangChain, with cost tracking and budgets |

**Feature domains:** messaging, streams, agents (companion/persona/researcher), subagents (a thread pinned to a stronger model; `SubagentService`, `subagent_runs`, `subagent:created` / `subagent:status_changed` events), memos (GAM), search (access, filters and the query log; the search pipeline is in `packages/memory`), attachments, conversations, invitations, activity feed, commands, emoji, AI usage tracking, user preferences, workspaces.

**Packages it runs in-process:** `packages/memory` is the GAM engine — conversation boundaries, memo extraction, recall, message search and the message index, and the memory tables, whose migrations (`packages/memory/migrations`) run alongside the backend's own. It reads streams, messages, members and access through `packages/record`. Both sit on `packages/backend-common`.

---

## Inter-Service Authentication

Services authenticate to each other using a shared `INTERNAL_API_KEY` sent in the `X-Internal-API-Key` header. User-facing auth uses the `wos_session` WorkOS session cookie set on `.threa.io` so it is valid across application subdomains.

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

---

## Infrastructure Summary

| Infrastructure           | Used by                                                    | Purpose                                                                                                                           |
| ------------------------ | ---------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Cloudflare Pages         | Frontend, Backoffice                                       | Static SPA hosting                                                                                                                |
| Cloudflare Workers       | Workspace Router, Backoffice Router                        | Edge API routing                                                                                                                  |
| Cloudflare KV            | Workspace Router, Control Plane                            | Workspace-to-region cache                                                                                                         |
| Railway                  | Backend, Control Plane, PostgreSQL                         | Application hosting                                                                                                               |
| PostgreSQL 17 + pgvector | Backend (`railway` db), Control Plane (`control_plane` db) | All persistent state                                                                                                              |
| AWS S3                   | Backend                                                    | File storage (per-region buckets)                                                                                                 |
| OpenRouter               | Backend                                                    | AI model gateway                                                                                                                  |
| Memory Service           | Sources pushing ingest, memo API callers                   | Standalone GAM engine on Railway with its own PostgreSQL 17 + pgvector database                                                   |
| Slack Bridge             | Memory Service                                             | Slack-to-memory ingest on Railway with its own PostgreSQL 17 database                                                             |
| WorkOS                   | Control Plane, Backend                                     | Authentication (OAuth/SSO) — backoffice uses the same client via `WORKOS_DEDICATED_REDIRECT_HOSTS` per-host redirect URI override |

---

## Multi-Region Design

The architecture is designed for multi-region from the start, though currently only `eu-north-1` is active:

- Each region gets its own Railway backend instance with its own PostgreSQL database and S3 bucket
- The control plane is global and assigns workspaces to regions at creation time
- The workspace router resolves regions at the edge via Cloudflare KV and proxies to the correct backend
- WebSocket connections go directly to the regional backend (no routing through Workers)
- Terraform in `infra/aws/` defines per-region S3 infrastructure (`us-east-1` module exists but is commented out)
