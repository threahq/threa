import type { OxlintFixtureCase } from "../../eslint/lib/oxlint"

export default {
  "apps/frontend/src/sync/stream-sync.ts": {
    source: "export const next = (tail) => Number(tail.latestBroadcastSequence) + 1",
    rule: "threa/no-broadcast-sequence-arithmetic",
  },
  "apps/frontend/src/sync/contiguity.ts": {
    source:
      "export const gap = (tail, event) => Number(event.broadcastSequence) > Number(tail.latestBroadcastSequence) + 1",
  },
} satisfies Record<string, OxlintFixtureCase>
