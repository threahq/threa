import { describe, expect, test } from "bun:test"
import { personaConfigPatchSchema, SYSTEM_PERSONA_EDITABLE_FIELDS } from "./persona-config"

describe("personaConfigPatchSchema style presets", () => {
  test("rejects an unknown preset value", () => {
    expect(personaConfigPatchSchema.safeParse({ tonePreset: "chipper" }).success).toBe(false)
  })
})

describe("SYSTEM_PERSONA_EDITABLE_FIELDS", () => {
  test("every editable field is a key the patch schema accepts", () => {
    for (const field of SYSTEM_PERSONA_EDITABLE_FIELDS) {
      expect(personaConfigPatchSchema.safeParse({ [field]: undefined }).success).toBe(true)
    }
    expect(personaConfigPatchSchema.parse({ escalationModel: "openrouter:openai/gpt-5.6-terra" })).toEqual({
      escalationModel: "openrouter:openai/gpt-5.6-terra",
    })
  })
})
