import { describe, expect, test } from "bun:test"
import { COMPONENT_TEST_FILES } from "../../oxlint.config"
import { componentStubAllowlist } from "../threa-plugin.js"
import { countViolations, ratchetOffences } from "../lib/ratchet"

describe("frontend tests mount real components", () => {
  test("no test stubs a component beyond the recorded ratchet", async () => {
    const found = await countViolations({
      engine: "oxlint",
      rule: "threa/no-component-stub",
      globs: COMPONENT_TEST_FILES,
    })
    const offences = ratchetOffences(found, componentStubAllowlist)

    expect(
      offences,
      `Component stubs moved off their recorded baseline (INV-39).\n\n` +
        `Went UP, or a file appeared: mount the real component and stub its data seams (hooks, API modules) instead.\n\n` +
        `Went DOWN: lower the number in componentStubAllowlist (eslint/allowlists/no-component-stub.js), or delete the entry.\n\n` +
        offences.join("\n")
    ).toEqual([])
  }, 120_000)
})
