import { describe, expect, test } from "bun:test"
import { bootstrapCacheOwners, bootstrapCacheReadAllowlist } from "../threa-plugin.js"
import { countViolations, ratchetOffences } from "../lib/ratchet"

describe("surfaces read IDB-stored bootstrap fields from IDB, not the query cache", () => {
  test("no file holds more hydration fallbacks or raw bootstrap reads than its recorded ratchet", async () => {
    const found = await countViolations({
      engine: "eslint",
      rule: "threa/bootstrap-cache-read",
      ruleOptions: [{ countFallbacks: true }],
      globs: ["apps/frontend/src/**/*.{ts,tsx}"],
      ignores: bootstrapCacheOwners,
      allowInlineConfig: false,
    })
    const offences = ratchetOffences(found, bootstrapCacheReadAllowlist)

    expect(
      offences,
      `Bootstrap query-cache reads of IDB-stored fields moved off their recorded baseline.\n\n` +
        `Went UP, or a file appeared: read the stored field from its IDB store hook (useWorkspaceStreams, ` +
        `useStreamFromStore, useWorkspaceMetadata, ...), which works on an offline cold start (INV-72). ` +
        `workspaceHydrationFallback/streamHydrationFallback and eslint-disabled raw reads both count here.\n\n` +
        `Went DOWN: lower the number in bootstrapCacheReadAllowlist ` +
        `(eslint/allowlists/bootstrap-cache-read.js), or delete the entry.\n\n${offences.join("\n")}`
    ).toEqual([])
  }, 120_000)
})
