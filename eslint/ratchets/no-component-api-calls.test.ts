import { describe, expect, test } from "bun:test"
import { componentApiCallAllowlist } from "../threa-plugin.js"
import { countViolations, ratchetOffences } from "../lib/ratchet"

describe("component files reach the server only through hooks", () => {
  test("no component file holds more server calls than its recorded ratchet", async () => {
    const found = await countViolations({
      engine: "eslint",
      rule: "threa/no-component-api-calls",
      globs: ["apps/frontend/src/components/**/*.tsx", "apps/frontend/src/pages/**/*.tsx"],
      ignores: ["**/*.{test,spec}.tsx"],
      allowInlineConfig: false,
    })
    const offences = ratchetOffences(found, componentApiCallAllowlist)

    expect(
      offences,
      `Server calls from component files moved off their recorded baseline.\n\n` +
        `Went UP, or a file appeared: move the call into a hook (hooks/ or a colocated use-*.ts) ` +
        `whose onSuccess writes the cache (INV-15, INV-71). The allowlist is the only exemption; ` +
        `an eslint-disable does not count here.\n\n` +
        `Went DOWN: lower the number in componentApiCallAllowlist ` +
        `(eslint/allowlists/no-component-api-calls.js), or delete the entry.\n\n${offences.join("\n")}`
    ).toEqual([])
  }, 120_000)
})
