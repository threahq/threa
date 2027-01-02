---
name: update-pi-remote-plugin
description: Keep the Threa Pi remote-control extension in `extensions/pi-remote/` aligned with the current Pi extension API and Threa bot-runtime public API. Use when asked to update, verify, sync, or troubleshoot the Pi remote plugin, `/remote-control`, or `threa-remote.ts`.
---

# Update Pi remote plugin

The adapter is `extensions/pi-remote/src/threa-remote.ts`; `extensions/pi-remote/README.md` is its contract (commands, config keys, sealed turns, trace detail).

1. Read the current Pi extension docs first: Pi changes independently of Threa. They ship with the installed package at `~/.bun/install/global/node_modules/@earendil-works/pi-coding-agent/docs/` (`extensions.md`; `packages.md` when packaging or dependencies change).
2. Check the Threa surfaces it calls: `apps/backend/src/features/public-api/`, the `/bot-runtime/*` and `/bot-invocations/*` routes, `apps/backend/src/features/bot-runtimes/`, and `packages/bot-runtime-client` (keyring and sealed module).
3. Edit the repo copy only. Users install `npm:@threahq/pi-remote`; never edit an installed copy.
4. Keep two design rules the code alone doesn't explain:
   - Bot API key only. No user-key fallback.
   - Threa-owned invocation rows are the work trigger, never polling stream messages.
5. Verify with `bun run --cwd extensions/pi-remote test` (plaintext and sealed suites). If a backend contract changed, run its backend tests too.

Optional smoke check: remove any `npm:@threahq/pi-remote` install or old `~/.pi/agent/extensions/threa-remote` copy, then `for e in bot-runtime-client harness-client pi-remote; do bun install --cwd extensions/$e; done; pi install "$PWD/extensions/pi-remote"`, and in Pi run `/reload` then `/remote-control status`.
