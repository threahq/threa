import { describe, expect, it } from "vitest"
import { resolveInternalAppPath } from "./internal-url"

describe("resolveInternalAppPath", () => {
  const origin = window.location.origin

  it("returns the router path for a same-origin absolute URL", () => {
    expect(resolveInternalAppPath(`${origin}/w/ws_1/s/stream_2?m=msg_3`)).toBe("/w/ws_1/s/stream_2?m=msg_3")
  })

  it("returns null for an external origin", () => {
    expect(resolveInternalAppPath("https://github.com/acme/repo/pull/42")).toBeNull()
  })
})
