import { describe, expect, test } from "bun:test"
import { rowCallInLoopAllowlist } from "../threa-plugin.js"
import { countViolations, ratchetOffences } from "../lib/ratchet"

const SERVER_GLOBS = [
  "apps/backend/src/**/*.ts",
  "apps/control-plane/src/**/*.ts",
  "apps/memory/src/**/*.ts",
  "apps/bridge/src/**/*.ts",
  "packages/backend-common/src/**/*.ts",
  "packages/memory/src/**/*.ts",
  "packages/record/src/**/*.ts",
]

describe("loops use a repository's set-based method when it has one", () => {
  test("no file awaits more row methods in loops than its recorded ratchet", async () => {
    const found = await countViolations({
      engine: "eslint",
      rule: "threa/no-row-call-in-loop-with-batch-sibling",
      globs: SERVER_GLOBS,
      ignores: ["**/*.test.ts"],
      allowInlineConfig: true,
    })
    const offences = ratchetOffences(found, rowCallInLoopAllowlist)

    expect(
      offences,
      `Row calls in loops moved off their recorded baseline.\n\n` +
        `Went UP, or a file appeared: collect the keys in the loop and call the batch sibling once ` +
        `after it (INV-56). A loop where each read needs the previous result takes ` +
        `"// eslint-disable-next-line threa/no-row-call-in-loop-with-batch-sibling -- <why>".\n\n` +
        `Went DOWN: lower the number in rowCallInLoopAllowlist ` +
        `(eslint/allowlists/no-row-call-in-loop-with-batch-sibling.js), or delete the entry.\n\n${offences.join("\n")}`
    ).toEqual([])
  }, 120_000)
})
