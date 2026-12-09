import { describe, test, expect } from "bun:test"
import { timestampPredicateAllowlist } from "../threa-plugin.js"
import { countViolations, ratchetOffences } from "../lib/ratchet"

describe("SQL never compares a timestamp for equality, and keyset bounds come from a KeysetCursor", () => {
  test("no file holds more timestamp predicates than its recorded ratchet", async () => {
    const found = await countViolations({
      engine: "eslint",
      rule: "threa/timestamp-predicates",
      ignores: ["**/*.test.ts", "**/migrations/**"],
      allowInlineConfig: false,
      globs: [
        "apps/backend/src/**/*.ts",
        "packages/backend-common/src/**/*.ts",
        "packages/record/src/**/*.ts",
        "packages/memory/src/**/*.ts",
        "apps/memory/src/**/*.ts",
        "apps/bridge/src/**/*.ts",
      ],
    })
    const offences = ratchetOffences(found, timestampPredicateAllowlist)

    expect(
      offences,
      `Timestamp predicates moved off their recorded baseline.\n\n` +
        `Went UP, or a file appeared: a timestamp that went through a JS Date loses its microseconds, ` +
        `so an equality never matches and a keyset page skips or repeats rows (INV-66). ` +
        `Bind KeysetCursor.at (apps/backend/src/lib/keyset-cursor.ts) or compare on an integer version. ` +
        `This count ignores eslint-disable comments, so a disable is a violation here.\n\n` +
        `Went DOWN: thank you — lower the number in timestampPredicateAllowlist ` +
        `(eslint/allowlists/timestamp-predicates.js), or delete the entry.\n\n${offences.join("\n")}`
    ).toEqual([])
  }, 120_000)
})
