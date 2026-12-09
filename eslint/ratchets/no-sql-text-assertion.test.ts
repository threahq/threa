import { describe, test, expect } from "bun:test"
import { sqlTextAssertionAllowlist } from "../threa-plugin.js"
import { countViolations, ratchetOffences } from "../lib/ratchet"

const SCANNED_GLOBS = [
  "apps/backend/src/**/*.test.ts",
  "apps/control-plane/src/**/*.test.ts",
  "packages/backend-common/src/**/*.test.ts",
  "packages/record/src/**/*.test.ts",
  "packages/memory/src/**/*.test.ts",
  "apps/memory/src/**/*.test.ts",
  "apps/memory/tests/**/*.test.ts",
  "apps/bridge/src/**/*.test.ts",
  "apps/bridge/tests/**/*.test.ts",
]

describe("SQL correctness is verified against a real schema, not by asserting on query text", () => {
  test("no test asserts on emitted SQL beyond the recorded ratchet", async () => {
    const found = await countViolations({ engine: "eslint", rule: "threa/no-sql-text-assertion", globs: SCANNED_GLOBS })
    const offences = ratchetOffences(found, sqlTextAssertionAllowlist)

    expect(
      offences,
      `SQL-text assertions moved off their recorded baseline.\n\n` +
        `Went UP, or a file appeared: an assertion on a query's TEXT does not ` +
        `verify the query. Move it to apps/backend/tests/integration/ — seed ` +
        `rows, run the statement, assert on what comes back — or, if the claim ` +
        `is genuinely about shape and has no runtime equivalent, drop it and ` +
        `name the surviving test so nobody reads it as behavioural coverage.\n\n` +
        `Went DOWN: thank you — lower the number in sqlTextAssertionAllowlist ` +
        `(eslint/allowlists/no-sql-text-assertion.js), or delete the entry.\n\n${offences.join("\n")}`
    ).toEqual([])
  }, 120_000)
})
