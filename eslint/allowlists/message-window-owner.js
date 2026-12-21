export const messageWindowOwners = {
  "apps/backend/src/features/messaging/thread-opening.ts": "MessageWindows and findThreadOpening themselves",
  "apps/backend/src/features/messaging/event-service.ts":
    "pages a stream's own messages for the app and the public API, which show the thread's opening above them",
  "apps/backend/src/features/agents/tools/search-workspace-tool.ts":
    "extends a MessageWindows window back to the start of its first message's conversation",
  "apps/backend/src/features/agents/researcher/researcher.ts":
    "reads one message either side of each search hit, then adds the opening of every hit's thread itself",
  "apps/backend/src/features/agents/companion/cross-surface-stitch.ts":
    "reads the parent stream around a thread's opening to find the conversation the thread forked from",
  "apps/backend/src/features/enclave-runtimes/claim-service.ts":
    "sealed history is ordered by the active stream's sequence, which the enclave folds by; the opening lives in another stream and needs its own protocol field",
  "apps/backend/src/features/public-api/handlers.ts":
    "sealed claim history is ordered by the active stream's sequence; the opening lives in another stream and needs its own protocol field",
}
