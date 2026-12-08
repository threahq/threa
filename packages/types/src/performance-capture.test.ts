import { describe, expect, it } from "bun:test"
import { performanceCaptureSchema, performanceSampleSchema } from "./performance-capture"

const sample = { name: "bootstrap.tx" as const, at: 1234.5, value: 12 }

function capture(overrides: Record<string, unknown> = {}) {
  return {
    captureId: "cap_01J",
    appVersion: "abc1234",
    deviceClass: "mid" as const,
    startedAt: "2026-08-02T10:00:00.000Z",
    samples: [sample],
    ...overrides,
  }
}

describe("performance capture schema", () => {
  it("rejects free-text fields via .strict()", () => {
    expect(performanceSampleSchema.safeParse({ ...sample, streamId: "stream_1" }).success).toBe(false)
    expect(performanceCaptureSchema.safeParse(capture({ userAgent: "Mozilla/5.0" })).success).toBe(false)
  })
})
