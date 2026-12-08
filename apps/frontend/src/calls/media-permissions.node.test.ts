import { describe, it, expect } from "vitest"
import { classifyMediaError } from "./media-permissions"

function domError(name: string, message = ""): Error {
  return Object.assign(new Error(message), { name })
}

describe("classifyMediaError", () => {
  it("maps a system/OS denial to os_denied", () => {
    expect(classifyMediaError(domError("NotAllowedError", "Permission denied by system")).kind).toBe("os_denied")
  })

  it("maps a permissions-policy block to blocked_by_policy", () => {
    expect(classifyMediaError(domError("NotAllowedError", "disallowed by permissions policy")).kind).toBe(
      "blocked_by_policy"
    )
  })

  it("maps missing hardware to no_device", () => {
    expect(classifyMediaError(domError("NotFoundError")).kind).toBe("no_device")
    expect(classifyMediaError(domError("OverconstrainedError")).kind).toBe("no_device")
  })
})
