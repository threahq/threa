import { describe, expect, test } from "bun:test"
import { wakeFailureDetail } from "./wake"

describe("wakeFailureDetail", () => {
  test("a started or already-running session has someone to answer the turn", () => {
    expect(wakeFailureDetail({ status: "started" })).toBeUndefined()
    expect(wakeFailureDetail({ status: "already running" })).toBeUndefined()
  })

  test("every other outcome leaves the invocation pending and is reported", () => {
    expect(wakeFailureDetail({ status: "failed", detail: "launch failed: bad MCP config" })).toBe(
      "failed: launch failed: bad MCP config"
    )
    expect(wakeFailureDetail({ status: "blocked" })).toBe("blocked")
    expect(wakeFailureDetail({ status: "skipped missing cwd", detail: "/repo/gone" })).toBe(
      "skipped missing cwd: /repo/gone"
    )
  })
})
