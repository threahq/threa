import { describe, expect, test } from "bun:test"
import { thinHandlerAllowlist } from "../threa-plugin.js"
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

describe("handlers call services, never repositories, transactions or SQL", () => {
  test("no handler module holds more data-layer calls than its recorded ratchet", async () => {
    const found = await countViolations({
      engine: "eslint",
      rule: "threa/thin-handlers",
      globs: SERVER_GLOBS,
      ignores: ["**/*.test.ts"],
      allowInlineConfig: false,
    })
    const offences = ratchetOffences(found, thinHandlerAllowlist)

    expect(
      offences,
      `Handler data-layer calls moved off their recorded baseline.\n\n` +
        `Went UP, or a file appeared: move the repository call, transaction or SQL into a service ` +
        `method and call that from the handler (INV-34), so REST, the bot socket and internal callers ` +
        `share one copy. eslint-disable does not count here.\n\n` +
        `Went DOWN: lower the number in thinHandlerAllowlist (eslint/allowlists/thin-handlers.js), ` +
        `or delete the entry.\n\n${offences.join("\n")}`
    ).toEqual([])
  }, 120_000)
})
