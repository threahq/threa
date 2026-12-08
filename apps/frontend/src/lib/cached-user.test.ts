import { afterEach, beforeEach, describe, expect, it } from "vitest"
import {
  clearCachedIdentity,
  getActiveAccountId,
  getCachedIdentity,
  setActiveAccountId,
  setCachedIdentity,
} from "./cached-user"

const ADA = { id: "workos_A", email: "ada@example.com", name: "Ada" }
const BEA = { id: "workos_B", email: "bea@example.com", name: "Bea" }

describe("cached account identities", () => {
  beforeEach(() => localStorage.clear())
  afterEach(() => localStorage.clear())

  it("round-trips one account's display identity", () => {
    setCachedIdentity(ADA)
    expect(getCachedIdentity("workos_A")).toEqual(ADA)
  })

  it("keeps each signed-in account's identity separate", () => {
    setCachedIdentity(ADA)
    setCachedIdentity(BEA)
    expect([getCachedIdentity("workos_A"), getCachedIdentity("workos_B")]).toEqual([ADA, BEA])
  })

  it("tracks the active account and forgets only that one on sign-out", () => {
    setCachedIdentity(ADA)
    setCachedIdentity(BEA)
    setActiveAccountId("workos_A")
    expect(getActiveAccountId()).toBe("workos_A")

    clearCachedIdentity("workos_A")
    expect({
      active: getActiveAccountId(),
      a: getCachedIdentity("workos_A"),
      b: getCachedIdentity("workos_B"),
    }).toEqual({ active: null, a: null, b: BEA })
  })
})
