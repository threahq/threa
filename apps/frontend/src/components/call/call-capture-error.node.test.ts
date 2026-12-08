import { describe, it, expect } from "vitest"
import { captureErrorText } from "./call-capture-error"

describe("captureErrorText", () => {
  it("should tell the user another app holds the device when it is busy", () => {
    expect(captureErrorText({ code: "capture_failed", kind: "device_busy" })).toMatch(/Another app or tab/)
  })

  it("should let a failed rollback trump the taxonomy — rejoin is the only recovery", () => {
    expect(captureErrorText({ code: "capture_rollback_failed", kind: "device_busy" })).toMatch(/leaving and rejoining/)
  })
})
