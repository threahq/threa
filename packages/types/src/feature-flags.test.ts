import { describe, test, expect } from "bun:test"
import { defineFlag, isFeatureFlagKey, resolveAgainstRegistry, type FeatureFlagRegistry } from "./feature-flags"

// Stand-in for a registry mid-rollout; the shipped one is empty between rollouts.
// `defaultOn` defaults to "on", which is NOT its first value — the case that
// distinguishes an explicit default from the old first-value-wins behaviour.
const registry = {
  wsOnly: defineFlag({ values: ["off", "on"], scopes: ["workspace"], default: "off" }),
  userOnly: defineFlag({ values: ["off", "on"], scopes: ["user"], default: "off" }),
  both: defineFlag({ values: ["off", "shadow", "active"], scopes: ["workspace", "user"], default: "off" }),
  defaultOn: defineFlag({ values: ["off", "on"], scopes: ["workspace"], default: "on" }),
} as const satisfies FeatureFlagRegistry

/**
 * Overrides as they actually arrive — parsed from a wire body, where `__proto__`
 * IS an own property. An object literal would instead set the prototype and test nothing.
 */
function polluted(): Record<string, string> {
  return JSON.parse('{"__proto__":"active","constructor":"active","toString":"active","hasOwnProperty":"active"}')
}

describe("resolveAgainstRegistry", () => {
  test("every flag falls back to its explicit default", () => {
    expect(resolveAgainstRegistry(registry, { workspace: {}, user: {} })).toEqual({
      wsOnly: "off",
      userOnly: "off",
      both: "off",
      defaultOn: "on",
    })
  })

  test("a workspace override beats the explicit default", () => {
    expect(resolveAgainstRegistry(registry, { workspace: { defaultOn: "off" }, user: {} }).defaultOn).toBe("off")
  })

  test("user override beats a workspace override for the same key", () => {
    expect(resolveAgainstRegistry(registry, { workspace: { both: "shadow" }, user: { both: "active" } })).toEqual({
      wsOnly: "off",
      userOnly: "off",
      both: "active",
      defaultOn: "on",
    })
  })

  test("workspace override is inert for a user-only flag", () => {
    expect(resolveAgainstRegistry(registry, { workspace: { userOnly: "on" }, user: {} })).toEqual({
      wsOnly: "off",
      userOnly: "off",
      both: "off",
      defaultOn: "on",
    })
  })

  test("overrides for retired keys and undeclared values are dropped", () => {
    expect(
      resolveAgainstRegistry(registry, {
        workspace: { retired: "on", wsOnly: "maybe" },
        user: { userOnly: "enabled" },
      })
    ).toEqual({ wsOnly: "off", userOnly: "off", both: "off", defaultOn: "on" })
  })
})

describe("prototype-chain keys", () => {
  test("are dropped from both layers rather than throwing", () => {
    expect(resolveAgainstRegistry(registry, { workspace: polluted(), user: polluted() })).toEqual({
      wsOnly: "off",
      userOnly: "off",
      both: "off",
      defaultOn: "on",
    })
  })

  test("are rejected by isFeatureFlagKey, so the write path 400s instead of throwing", () => {
    expect({
      constructor: isFeatureFlagKey("constructor"),
      toString: isFeatureFlagKey("toString"),
      hasOwnProperty: isFeatureFlagKey("hasOwnProperty"),
    }).toEqual({ constructor: false, toString: false, hasOwnProperty: false })
  })
})
