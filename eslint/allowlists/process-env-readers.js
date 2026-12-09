export const processEnvReaders = {
  "apps/backend/src/lib/env.ts": "the backend's config module",
  "apps/control-plane/src/config.ts": "the control plane's config module",
  "packages/backend-common/src/logger.ts": "the logger is built at import, before any config exists",
  "packages/backend-common/src/db/connection-hold.ts":
    "the held-connection guard runs inside library calls of every service, none of which has its config in scope",
  "apps/backend/src/features/sandboxes/docker-runner.ts": "forwards the environment to the sandbox subprocess",
  "apps/backend/src/features/sandboxes/box/broker-main.ts":
    "entrypoint of the sandbox broker, a separate process that never loads the backend's config",
  "apps/memory/src/index.ts": "entrypoint that hands process.env to loadConfig",
  "apps/bridge/src/index.ts": "entrypoint that hands process.env to loadConfig",
}
