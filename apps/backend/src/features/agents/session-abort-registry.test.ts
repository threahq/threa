import { describe, expect, test } from "bun:test"
import { SessionAbortRegistry } from "./session-abort-registry"

describe("SessionAbortRegistry", () => {
  test("abort fires the registered controller and returns true", () => {
    const registry = new SessionAbortRegistry()
    const controller = registry.register("session_1", { workspaceId: "ws_1", streamId: "stream_1" })
    expect(registry.abort("session_1", "user_abort")).toBe(true)
    expect(controller.signal.aborted).toBe(true)
  })

  test("multiple sessions are isolated", () => {
    const registry = new SessionAbortRegistry()
    const a = registry.register("session_a", { workspaceId: "ws_1", streamId: "stream_1" })
    const b = registry.register("session_b", { workspaceId: "ws_1", streamId: "stream_2" })
    registry.abort("session_a")
    expect(a.signal.aborted).toBe(true)
    expect(b.signal.aborted).toBe(false)
  })
})
