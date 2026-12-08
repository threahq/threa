# Threa

Threa is a chat app for teams that keeps the knowledge in its conversations: messages, channels, scratchpads and threads, with an AI memory (GAM) that extracts and recalls what was decided. Scratchpads, not channels, are the entry point.

Monorepo (Bun workspaces). `apps/backend` is the regional Express API, Socket.io and workers; `apps/frontend` is React + Vite; `apps/control-plane` owns global auth and workspace creation; `apps/workspace-router` is the Cloudflare edge router. Shared code lives in `packages/*` (`packages/types` holds the API types). Every app and how they talk: `docs/system-overview.md`. The rules lint, types and reviews cite as `INV-n`: `docs/invariants.md`.

## Commands

- Install: `bun install`. Bun is the runtime and package manager; never node or npm.
- Backend unit tests: `bun run test:unit <paths under apps/backend>` (e.g. `src/features/streams`).
- Backend integration tests (test Postgres on localhost:5455, `bun run test:db:start`): `bun run --cwd apps/backend test:integration <paths>`.
- Frontend tests (vitest): `bun run --cwd apps/frontend test <paths under apps/frontend>`.
- Typecheck: `bun run typecheck <packages>` (e.g. `apps/backend packages/types apps/frontend`).
- Lint: `bun run lint`.

Run the tests for the paths you touched; CI runs everything.

## Irreversible actions

- This repository is public and MIT-licensed. Code, fixtures, branch names, commit messages and PR text are world-readable: synthetic data only, credentials and production identifiers only in the environment.
- Stacked PRs go through `gh stack`; load the `gh-stack` skill before the first stack command. Merge a stack with `gh stack merge <top-pr> --yes --squash`. If it fails, stop and report. Never `gh stack unstack` to merge layer by layer: it deletes base branches, which closes every PR above, and GitHub refuses to reopen them.
- Production data is read-only for agents (`prod-db-readonly` skill). Merge, deploy and production writes wait for the developer's explicit go-ahead.
