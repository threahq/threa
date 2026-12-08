import { describe, expect, test } from "bun:test"
import { sqlTextAssertionAllowlist } from "../threa-plugin.js"
import { countViolations, ratchetOffences } from "./ratchet"

const RULE = "threa/no-sql-text-assertion"
const ALLOWLISTED = Object.keys(sqlTextAssertionAllowlist)

describe("countViolations", () => {
  test("both engines count the same violations per repo-relative file", async () => {
    const counts = {
      eslint: await countViolations({ engine: "eslint", rule: RULE, globs: ALLOWLISTED }),
      oxlint: await countViolations({ engine: "oxlint", rule: RULE, globs: ALLOWLISTED }),
    }

    expect(counts).toEqual({ eslint: sqlTextAssertionAllowlist, oxlint: sqlTextAssertionAllowlist })
  }, 60_000)

  test("ignores drop matching files from the count", async () => {
    const [first, ...rest] = ALLOWLISTED

    const counts = await countViolations({ engine: "oxlint", rule: RULE, globs: ALLOWLISTED, ignores: rest })

    expect(counts).toEqual({ [first!]: sqlTextAssertionAllowlist[first!]! })
  }, 60_000)

  test("refuses what it cannot count honestly", async () => {
    const refusals = await Promise.all([
      countViolations({ engine: "oxlint", rule: RULE, globs: ALLOWLISTED, allowInlineConfig: false }).catch(
        (error: Error) => error.message
      ),
      countViolations({ engine: "oxlint", rule: RULE, globs: ["apps/no-such-app/**/*.ts"] }).catch(
        (error: Error) => error.message
      ),
      countViolations({ engine: "eslint", rule: RULE, globs: ["apps/no-such-app/**/*.ts"] }).catch(
        (error: Error) => error.message
      ),
    ])

    expect(refusals).toEqual([
      expect.stringContaining("cannot ignore inline disable directives"),
      expect.stringContaining("No files matching"),
      expect.stringContaining("No files matching"),
    ])
  })
})

describe("ratchetOffences", () => {
  test("reports a raised count, a new file and a lowered count", () => {
    expect(
      ratchetOffences({ "a.ts": 3, "new.ts": 1, "b.ts": 1 }, { "a.ts": 2, "b.ts": 2, "same.ts": 1, "gone.ts": 1 })
    ).toEqual([
      "a.ts: allowed 2, found 3",
      "b.ts: allowed 2, found 1",
      "gone.ts: allowed 1, found 0",
      "new.ts: allowed 0, found 1",
      "same.ts: allowed 1, found 0",
    ])
  })
})
