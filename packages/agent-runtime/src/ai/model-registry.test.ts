import { describe, test, expect } from "bun:test"
import { createModelRegistry } from "./model-registry"

describe("ModelRegistry", () => {
  const registry = createModelRegistry()

  describe("supportsVision", () => {
    test("returns true for models with image input modality", () => {
      expect(registry.supportsVision("openrouter:anthropic/claude-sonnet-5")).toBe(true)
      expect(registry.supportsVision("openrouter:anthropic/claude-haiku-4.5")).toBe(true)
      expect(registry.supportsVision("openrouter:google/gemini-2.5-flash")).toBe(true)
      expect(registry.supportsVision("openrouter:openai/gpt-5.6-sol")).toBe(true)
      expect(registry.supportsVision("openrouter:openai/gpt-5.4-mini")).toBe(true)
    })
  })

  describe("isSingleRegion", () => {
    test("marks only the models declared single-region", () => {
      expect({
        savant: registry.isSingleRegion("subq:subq-savant-1.4"),
        sonnet: registry.isSingleRegion("openrouter:anthropic/claude-sonnet-5"),
        unknown: registry.isSingleRegion("unknown:model"),
      }).toEqual({ savant: true, sonnet: false, unknown: false })
    })
  })
})
