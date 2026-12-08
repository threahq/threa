import { describe, it, expect } from "bun:test"
import { z } from "zod"
import { botE2eKeyringFields, setStatusSchema, statusPresetSchema, statusDurationSchema } from "./schemas"

describe("setStatusSchema", () => {
  it("rejects an empty status (no emoji, blank text)", () => {
    expect(setStatusSchema.safeParse({ emoji: null, text: "   ", expiresAt: null }).success).toBe(false)
    expect(setStatusSchema.safeParse({ emoji: null, text: null, expiresAt: null }).success).toBe(false)
  })

  it("rejects an expiry absurdly far in the future", () => {
    const farFuture = new Date(Date.now() + 400 * 24 * 60 * 60 * 1000).toISOString()
    expect(setStatusSchema.safeParse({ emoji: "dart", text: null, expiresAt: farFuture }).success).toBe(false)
  })
})

describe("statusDurationSchema", () => {
  it("rejects a non-positive or unknown calendar value", () => {
    expect(statusDurationSchema.safeParse({ kind: "duration", minutes: 0 }).success).toBe(false)
    expect(statusDurationSchema.safeParse({ kind: "calendar", calendar: "never" }).success).toBe(false)
  })
})

describe("statusPresetSchema", () => {
  it("rejects a preset with neither emoji nor text", () => {
    const result = statusPresetSchema.safeParse({ id: "x", emoji: null, text: null, defaultDuration: null })
    expect(result.success).toBe(false)
  })
})

describe("botE2eKeyringFields", () => {
  it("should keep an empty keyring when a heartbeat unregisters every key", () => {
    const schema = z.object(botE2eKeyringFields)
    expect({ empty: schema.parse({ e2eKeys: [] }), absent: schema.parse({}) }).toEqual({
      empty: { e2eKeys: [] },
      absent: {},
    })
  })
})
