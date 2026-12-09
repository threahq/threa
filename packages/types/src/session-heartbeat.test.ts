import { describe, expect, test } from "bun:test"
import { ACTIVE_SESSION_WINDOW_MS, PERIODIC_HEARTBEAT_INTERVAL_MS } from "./constants"

describe("session heartbeat timing", () => {
  test("should keep the heartbeat interval under the active-session window", () => {
    expect(PERIODIC_HEARTBEAT_INTERVAL_MS).toBeLessThan(ACTIVE_SESSION_WINDOW_MS)
  })
})
