import { describe, expect, it } from "bun:test"
import { updateWorkspaceSettingsSchema } from "./handlers"

describe("updateWorkspaceSettingsSchema voiceSteeringWords", () => {
  it("accepts a list and trims each entry", () => {
    const parsed = updateWorkspaceSettingsSchema.parse({ voiceSteeringWords: ["  Acme  ", "pgvector"] })
    expect(parsed.voiceSteeringWords).toEqual(["Acme", "pgvector"])
  })
})

describe("updateWorkspaceSettingsSchema defaultCompanionPersonaId", () => {})

describe("updateWorkspaceSettingsSchema billingTimezone", () => {
  it("rejects a zone Intl cannot resolve", () => {
    expect(updateWorkspaceSettingsSchema.safeParse({ billingTimezone: "Mars/Olympus" }).success).toBe(false)
    expect(updateWorkspaceSettingsSchema.safeParse({ billingTimezone: "UTC+1" }).success).toBe(false)
    expect(updateWorkspaceSettingsSchema.safeParse({ billingTimezone: "" }).success).toBe(false)
  })
})
