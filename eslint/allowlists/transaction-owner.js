export const transactionConnectHolders = {
  "apps/backend/src/features/enclave-runtimes/claim-nudge.ts": "holds the enclave claim LISTEN connection open",
  "packages/backend-common/src/outbox/dispatcher.ts": "holds the outbox fan-out LISTEN connection open",
  "apps/control-plane/src/features/workos-authz/org-admin-lock.ts":
    "a session-level advisory lock lives on the connection that took it",
}
