import { describe, expect, test } from "bun:test"
import { scrollPositioningEffectAllowlist } from "../threa-plugin.js"
import { countViolations, ratchetOffences } from "../lib/ratchet"

describe("a stream open lands once, from resolveStreamLanding (INV-70)", () => {
  test("no file gains a scroll-positioning effect beyond the recorded ratchet", async () => {
    const found = await countViolations({
      engine: "oxlint",
      rule: "threa/no-scroll-positioning-effect",
      globs: ["apps/frontend/src/**/*.{ts,tsx}"],
      ignores: ["apps/frontend/src/**/*.test.{ts,tsx}"],
    })
    const offences = ratchetOffences(found, scrollPositioningEffectAllowlist)

    expect(
      offences,
      `Scroll-positioning effects moved off their recorded baseline.\n\n` +
        `Went UP, or a file appeared: an on-open landing is a StreamLanding variant with a resolver branch, ` +
        `a decision-table case and a first-paint browser spec, never another scroll effect. A scroll effect ` +
        `that is not a landing goes into eslint/allowlists/no-scroll-positioning-effect.js with its reason in review.\n\n` +
        `Went DOWN: lower the number in that allowlist, or delete the entry.\n\n${offences.join("\n")}`
    ).toEqual([])
  }, 120_000)
})
