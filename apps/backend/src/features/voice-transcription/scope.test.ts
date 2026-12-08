import { describe, expect, it, spyOn } from "bun:test"
import { createDecideVoiceBoundaryScope } from "./scope"
import { logger } from "../../lib/logger"

const input = {
  currentRaw: "current",
  predecessorRaw: "raw prior",
  predecessorMarkdown: "Prior.",
  workspaceId: "ws",
  userId: "user",
  sessionId: "session",
  deadline: "live" as const,
}

describe("createDecideVoiceBoundaryScope", () => {
  it("returns typed provider failure with only bounded sanitized diagnostics", async () => {
    const sentinel = "secret transcript and provider code"
    const logs: unknown[][] = []
    const info = spyOn(logger, "info").mockImplementation((...args: unknown[]) => {
      logs.push(args)
      return logger
    })
    const decide = createDecideVoiceBoundaryScope({
      ai: {
        generateObject: async () => {
          throw Object.assign(new Error(sentinel), { code: sentinel, status: 429 })
        },
      } as never,
    })
    try {
      expect(await decide(input)).toEqual({ status: "provider_error" })
      expect(logs[0]?.[0]).toMatchObject({
        outcome: "provider_error",
        errorName: "Error",
        errorCode: "other",
        errorStatus: 429,
      })
      expect(JSON.stringify(logs)).not.toContain(sentinel)
    } finally {
      info.mockRestore()
    }
  })
})
