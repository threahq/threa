export const queryOwners = {
  "apps/backend/src/features/streams/access.ts":
    "INV-62 owner: composes the stream access predicate into its own statements",
  "apps/backend/src/features/workspaces/viewer-browse.ts":
    "INV-62 owner: composes the people browse predicate into its own statements",
  "apps/backend/src/features/enclave-runtimes/claim-nudge.ts":
    "LISTEN, NOTIFY and keepalive on the connection the listener holds",
  "apps/control-plane/src/features/workos-authz/org-admin-lock.ts":
    "a session-level advisory lock lives on the connection that took it",
  "apps/memory/src/app.ts": "the readiness probe pings the pool",
  "packages/backend-common/src/test-database.ts": "creates and drops throwaway test databases",
}

export const queryInRepositoryAllowlist = {
  "apps/backend/src/features/public-api/bot-api-key-service.ts": 2,
  "apps/backend/src/features/public-api/handlers.ts": 1,
  "apps/backend/src/features/streams/effective-read-state.ts": 1,
  "apps/backend/src/features/streams/notification-resolver.ts": 3,
  "apps/backend/src/features/user-api-keys/service.ts": 1,
  "apps/backend/src/features/workspaces/people.ts": 1,
  "apps/bridge/src/mirror/channels.ts": 3,
  "apps/bridge/src/mirror/installation.ts": 4,
  "apps/bridge/src/mirror/removals.ts": 8,
  "apps/bridge/src/mirror/users.ts": 4,
  "apps/bridge/src/reconcile/cursors.ts": 7,
  "apps/bridge/src/slack/tokens.ts": 4,
  "apps/control-plane/src/lib/workos-event-poller-lock.ts": 9,
  "apps/control-plane/src/server.ts": 1,
  "apps/memory/src/drain.ts": 2,
  "packages/memory/src/conversations/boundary-extraction-service.ts": 4,
  "packages/memory/src/conversations/conversation-assigner.ts": 1,
  "packages/memory/src/conversations/deterministic-assignment.ts": 1,
  "packages/memory/src/conversations/thread-follows-anchor.ts": 1,
  "packages/memory/src/memos/audience.ts": 1,
}
