import { describe, test, expect } from "bun:test"
import { deriveDeviceKey } from "./socket"

describe("deriveDeviceKey", () => {
  test("should derive the same key as the frontend's getDeviceKey when given the shared test vector", () => {
    expect(deriveDeviceKey("Mozilla/5.0 (device-key test vector)")).toBe("bce14e5cab2a4adb")
  })
})
