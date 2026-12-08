import { describe, expect, test } from "bun:test"
import type { Persona } from "../persona-repository"
import { resolvePersonaStyleSlots } from "./config"

function persona(overrides: Partial<Persona> = {}): Persona {
  return {
    id: "persona_x",
    workspaceId: null,
    slug: "x",
    name: "X",
    description: null,
    avatarEmoji: null,
    avatarUrl: null,
    systemPrompt: "base",
    model: "m",
    escalationModel: null,
    temperature: null,
    maxTokens: null,
    enabledTools: null,
    tonePreset: null,
    brevityPreset: null,
    tonePrompt: null,
    brevityPrompt: null,
    managedBy: "system",
    ownerUserId: null,
    status: "active",
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  }
}

describe("resolvePersonaStyleSlots", () => {
  test("free text wins over a preset if both are somehow present", () => {
    const slots = resolvePersonaStyleSlots(persona({ tonePreset: "warm", tonePrompt: "Custom tone." }))
    expect(slots.tone).toBe("Custom tone.")
  })
})
