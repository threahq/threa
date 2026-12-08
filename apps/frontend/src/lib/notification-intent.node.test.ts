import { describe, it, expect } from "vitest"
import { setNotificationIntent, takeNotificationIntent } from "./notification-intent"

describe("notification-intent", () => {
  it("take returns the stashed id once, then null (one-shot)", () => {
    setNotificationIntent("ws_1", "user_recipient")

    expect(takeNotificationIntent("ws_1")).toBe("user_recipient")
    expect(takeNotificationIntent("ws_1")).toBeNull()
  })

  it("take returns null when the workspace does not match the stashed intent", () => {
    setNotificationIntent("ws_a", "user_recipient")

    expect(takeNotificationIntent("ws_b")).toBeNull()
    expect(takeNotificationIntent("ws_a")).toBe("user_recipient")
  })
})
