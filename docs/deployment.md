# Deployment

The production setup the repository can't show: dashboard bindings, secrets, environment values, traps and rollback. Topology: `docs/system-overview.md`. Build and service config: each app's `railway.toml`, `wrangler.production.toml` and `Dockerfile.*`.

## Overview

| Component         | Platform           | Trigger                                                       | URL                                            |
| ----------------- | ------------------ | ------------------------------------------------------------- | ---------------------------------------------- |
| Backend           | Railway            | Push to `main` touching its `watchPatterns`                   | `backend-production-6634.up.railway.app`       |
| Control-plane     | Railway            | Push to `main` touching its `watchPatterns`                   | `control-plane-production-7495.up.railway.app` |
| db-read-proxy     | Railway            | Push to `main` touching its `watchPatterns`                   | Railway-generated domain                       |
| PostgreSQL (prod) | Railway            | Only when `Dockerfile.postgres` changes                       | Active primary private DNS on port 5432        |
| Workspace-router  | Cloudflare Workers | Successful `CI` on `main` (`deploy-cloudflare.yml`)           | `app.threa.io/api/*`                           |
| Frontend          | Cloudflare Pages   | Successful `CI` on `main`, using CI's built frontend artifact | `app.threa.io`                                 |
| Backoffice-router | Cloudflare Workers | Successful `CI` on `main`                                     | `admin.threa.io/*`                             |
| Backoffice        | Cloudflare Pages   | Successful `CI` on `main`                                     | `admin.threa.io`                               |
| Public site       | Cloudflare Pages   | Successful `CI` on `main`                                     | `threa.io`                                     |

`deploy-cloudflare.yml` deploys only when the CI run's commit is still the tip of `main`, so a late or rerun CI for an older commit never rolls a surface back. There is no hosted staging environment; `bun run dev:remote` exposes the local stack over Tailscale. Post-merge verification: `bun run monitor` (`monitor-prod` skill).

## Railway

### Workspace `COPY` discipline

Every Dockerfile that runs `bun install --frozen-lockfile` must `COPY` every workspace `package.json` under `apps/*` and `packages/*`, used or not: the root `bun.lock` lists them all, and a missing one makes the install try to rewrite the lockfile and die with `lockfile had changes, but lockfile is frozen`. That took backend and control-plane down once ([#338](https://github.com/threahq/threa/pull/338)). `bun run check:dockerfiles` (part of `lint`) names the missing line when you add a workspace.

### Runtime image pins

The backend, control-plane, db-read-proxy, enclave, bridge and memory Dockerfiles pin base images by exact tag and multi-platform digest, and their Bun pins stay in step. The enclave bundles with Bun and runs on a separate Node image. PostgreSQL image changes need a separate, recovery-aware review.

To bump: `docker buildx imagetools inspect oven/bun:<version>` (and `node:<version>-slim` for the enclave), put the index digest in each affected `FROM`, rebuild, run `bun run check:dockerfiles`, and verify a frozen-lockfile install under the new Bun and X25519 `deriveBits` under the new Node before shipping.

### Migrations and health

Backend and control-plane run their migrations at startup under a Postgres advisory lock, so a rolling deploy never runs them twice. Railway's health check is `GET /health`; `/readyz` adds pool stats but isn't used for it. A new container takes traffic once its health check passes, and the old one gets SIGTERM and drains.

### PostgreSQL

`Dockerfile.postgres` is Railway's Postgres 17 image plus pgvector, on a persistent volume. Its `watchPatterns` is only `Dockerfile.postgres`: without it every push to `main` would restart the database and drop every connection. Backend and control-plane share the instance with separate databases, `railway` and `control_plane`.

The active primary can change after a volume restore. Check every database client and the exporter against the selected service before restarting writers. See [infrastructure plans and recovery](../infra/README.md).

### Port 8080

Railway services always listen on the injected `PORT` (8080), whatever the Dockerfile `EXPOSE`s. Internal URLs must use `:8080`:

| Service       | Variable            | Value                                                                   |
| ------------- | ------------------- | ----------------------------------------------------------------------- |
| Backend       | `CONTROL_PLANE_URL` | `http://control-plane.railway.internal:8080`                            |
| Control-plane | `REGIONS`           | `{"eu-north-1":{"internalUrl":"http://backend.railway.internal:8080"}}` |

The Cloudflare routers can't reach the private network; they call the public `*.up.railway.app` URLs in their `wrangler.production.toml`.

## Cloudflare

- **Workspace-router route binding** lives in the Cloudflare dashboard (Workers Routes on the `threa.io` zone), not in the repo. The backoffice-router's binding is declared in its `wrangler.production.toml` and re-provisioned on every deploy.
- **Secrets:** each router's `INTERNAL_API_KEY` is set out of band: `bunx wrangler secret put INTERNAL_API_KEY --config wrangler.production.toml`.
- **Domain sharing:** Workers Routes take priority over Pages, so on `app.threa.io` `/api/*` reaches the router and everything else reaches Pages.
- **Source maps:** the CI frontend build uploads hidden source maps to each regional PostHog project (`apps/frontend/scripts/posthog-source-maps.ts`; GitHub secrets `POSTHOG_CLI_TOKEN` and `POSTHOG_ENV_ID_EU`, plus `POSTHOG_ENV_ID_US` once a US project exists; skipped when unset). The deploy job always strips `*.map` before Pages, so maps never ship.

### Service notice

Operators can [edit service notices](https://app.threa.io/ops/service-notice) even when Railway and Threa sign-in are unavailable. The [public notice](https://app.threa.io/service-status.json) is readable without credentials. A visible tab checks every minute and on return. A failed read leaves the last confirmed banner in an open tab. A new tab has no previous message to show.

Use the global notice for shared failures. It hides regional notices until cleared. For a regional incident choose the workspace's hosting region. Multiple regions can have separate messages. Tabs without a known workspace region, including sign-in, show all affected regions with labels. All messages are public. Clients predating regional support display only the global message until updated.

**Before the first production deploy**

1. Protect only `app.threa.io/ops/service-notice` with a dedicated [Cloudflare Access application](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/self-hosted-public-app/). Allow the designated operators. For automation, add a Service Auth policy for a [dedicated service token](https://developers.cloudflare.com/cloudflare-one/access-controls/service-credentials/service-tokens/) used only here. Anyone with this token can change the public message. Store its ID and secret as `NOTICE_ACCESS_CLIENT_ID` and `NOTICE_ACCESS_CLIENT_SECRET` in the authorized operator environment. The agent workflow is in [service-notice](../.agents/skills/service-notice/SKILL.md).
2. Create a dedicated private R2 bucket without a public URL or expiry rule. Read the current public notice and confirm its content with the incident lead. Upload that JSON as `service-status.json` once, only to the empty bucket. A clear notice is `{"message":null}`. Verify the stored message matches the live one immediately before cutover.
3. Configure the **production** environment of `threa-frontend` Pages with the [R2 binding](https://developers.cloudflare.com/pages/functions/bindings/#r2-buckets) `SERVICE_NOTICES`, `NOTICE_ACCESS_ISSUER` set to `https://<team>.cloudflareaccess.com` without a trailing slash, and `NOTICE_ACCESS_AUD` set to this application's audience tag. Keep previews isolated. Ensure cache rules respect `no-store` on both paths. The next normal Pages deployment activates these bindings.
4. After rollout, check `bun run notice status` against the pre-deploy message. Verify a signed-out request to the controls is challenged and an allowed operator sees the same message. Check the same control page with an authenticated service token GET, with redirects disabled, to confirm Access forwards its assertion. If an old installed app opens Threa instead, use a fresh private window or activate the latest app update. Exercise publish, update and clear locally with synthetic data. Never exercise test messages in production.

Changes use [conditional R2 writes](https://developers.cloudflare.com/r2/reference/consistency/#conditional-writes). Reload and review conflicts. Clear explicitly after verified recovery. Deleting the object, removing the binding or storing invalid data makes reads fail. Subsequent deploys must leave the object alone. To suspend edits, disable the Access policies and leave public reads running. Avoid rolling back Pages to a pre-cutover build. Its baked message overrides the live notice. Revert the affected app changes in a new build while retaining the notice functions and R2 binding, then verify the public notice again.

### DNS

| Subdomain        | CNAME target                             |
| ---------------- | ---------------------------------------- |
| `app.threa.io`   | bound directly to `threa-frontend` Pages |
| `admin.threa.io` | `threa-backoffice.pages.dev`             |

The `admin.threa.io` target is mostly cosmetic: its Workers Route intercepts traffic before Pages.

### Manual deploy

If CI is unavailable, deploy from the app directory: `bunx wrangler deploy --config wrangler.production.toml` for a router, `bun run build && bunx wrangler pages deploy dist --project-name <project> --branch main` for a Pages project (`threa-frontend`, `threa-backoffice`, `threa-public-site`). A manual frontend deploy skips the retained-assets fold CI runs (`apps/frontend/scripts/retain-assets.ts`), so tabs still on the previous build lose their lazy chunks; run that script against the CI cache, or expect "Failed to fetch dynamically imported module" until those tabs update.

## Environment

The full lists are the config schemas: `apps/backend/src/lib/env.ts` and `apps/control-plane/src/config.ts`. Production values that matter:

| Variable                         | Value                                                                                            |
| -------------------------------- | ------------------------------------------------------------------------------------------------ |
| `CORS_ALLOWED_ORIGINS`           | backend `https://app.threa.io`; control-plane `https://app.threa.io,https://admin.threa.io`      |
| `COOKIE_DOMAIN`                  | `.threa.io`                                                                                      |
| `SESSION_COOKIE_NAME`            | `wos_session`; backend and control-plane refuse to boot without it                               |
| `WORKOS_REDIRECT_URI`            | `https://app.threa.io/api/auth/callback`                                                         |
| `REGION`                         | `eu-north-1`                                                                                     |
| `BRIDGE_API_KEY`                 | region-to-region secret for shared channels, the same value in every region                      |
| `WORKSPACE_ROUTER_URL`           | how regions reach shared-channel partners                                                        |
| `FRONTEND_URL`                   | `https://app.threa.io`; post-auth redirects and backoffice deep links                            |
| `PLATFORM_ADMIN_WORKOS_USER_IDS` | WorkOS user ids seeded as platform admins at startup; without it the backoffice refuses everyone |
| `WORKOS_ENVIRONMENT_ID`          | `environment_<ULID>`, from the WorkOS dashboard URL (the SDK can't read it); optional            |

**`WORKOS_DEDICATED_REDIRECT_HOSTS`** (control-plane, `admin.threa.io` in prod): for a request that arrived through the backoffice-router, the control plane sends `https://${host}/api/auth/callback` as the WorkOS redirect URI instead of `WORKOS_REDIRECT_URI`. The host signal is the routers' custom `X-Threa-Host` header, never `X-Forwarded-Host`: Railway's edge overwrites that with its own ingress hostname, which once silently disabled the override and bounced admin logins to the main app.

**`ATTACHMENT_MALWARE_SCAN_ENABLED`** checks only the first 8 KiB for the EICAR test signature. It is not malware detection, and neither result means an attachment is clean. Encrypted uploads are unscannable and get `e2e_unscanned`.

**Enclave:** it has its own `OPENROUTER_API_KEY`; its no-training routing does not establish zero retention ([retention policy](../apps/enclave/README.md#retention-policy)).

### PostHog residency

One PostHog project per region, and a service reports to the project for the region it runs in. The `eu-north-1` backend and the control-plane both run in `europe-west4`, so both use the EU project (`POSTHOG_HOST=https://eu.i.posthog.com`). The control-plane is global in role but its data is in the EU Postgres, so its telemetry going to a US project would move EU personal data out of region. `POSTHOG_PROJECT_TOKEN` and `POSTHOG_HOST` are set together or not at all: one alone fails boot; neither in production boots with a warning and error reporting off.

### Cloudflare Realtime (calls)

Each environment has its own Cloudflare Realtime (SFU) app; never share one, because the app secret is the media-plane credential.

- **Provision** once per environment with an account token carrying `Cloudflare Calls: Edit`:

  ```sh
  curl -X POST "https://api.cloudflare.com/client/v4/accounts/{account_id}/calls/apps" \
    -H "Authorization: Bearer {account_token}" \
    -H "Content-Type: application/json" \
    -d '{"name":"threa-calls-prod"}'
  ```

  The response carries the app id and the secret. The secret is shown once.

- Set `CLOUDFLARE_REALTIME_APP_ID` and `CLOUDFLARE_REALTIME_APP_SECRET` as Railway variables on the backend service only. Both or neither: one alone fails boot; neither boots normally and every calls surface answers 503 `CALLS_UNAVAILABLE`.
- **Outstanding GDPR item:** the SFU decrypts media to route it, so it is a content-level processor from the first real call. Calls shipped pre-launch by product decision (2026-07-20); Cloudflare's DPA and processor-register entry must land before external users. The entry has to say the media path is transit-only (needs a Cloudflare source), and that v1 has no recording or server-side audio, so Threa stores only call metadata under normal message-data rules.

## Rollback

- **Railway:** redeploy a previous deployment from the dashboard, or `railway redeploy --service <service> --yes` to rebuild the current commit.
- **Cloudflare:** `git checkout <previous-commit>`, then the manual deploy above (mind the retained-assets caveat for the frontend).
- **Migrations** are forward-only: undo with a new migration.
