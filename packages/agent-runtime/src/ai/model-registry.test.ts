import { describe, test, expect } from "bun:test"
import { createModelRegistry, parseModelRegistry } from "./model-registry"

describe("ModelRegistry", () => {
  const registry = createModelRegistry()

  describe("supportsVision", () => {
    test("returns true for models with image input modality", () => {
      expect(registry.supportsVision("openrouter:anthropic/claude-sonnet-5")).toBe(true)
      expect(registry.supportsVision("openrouter:anthropic/claude-haiku-4.5")).toBe(true)
      expect(registry.supportsVision("openrouter:google/gemini-3.8-flash")).toBe(true)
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

  describe("catalog rules", () => {
    test("recommended models follow the agreed order", () => {
      const ranked = registry
        .getModelIds()
        .filter((id) => registry.getRecommendedRank(id) !== null)
        .sort((a, b) => registry.getRecommendedRank(a)! - registry.getRecommendedRank(b)!)
      expect(ranked).toEqual([
        "openrouter:anthropic/claude-haiku-5.5",
        "openrouter:anthropic/claude-sonnet-5.5",
        "openrouter:openai/gpt-6-luna",
        "openrouter:openai/gpt-6.1-terra",
        "openrouter:google/gemini-3.8-flash",
        "openrouter:google/gemini-4-hydrogen",
        "openrouter:google/gemini-4-neon",
      ])
    })

    test("tiers, successors and labs resolve", () => {
      expect({
        premium: registry.getTier("openrouter:anthropic/claude-opus-5.5"),
        locked: registry.getTier("openrouter:openai/gpt-6.3-astra"),
        standard: registry.getTier("openrouter:openai/gpt-6.2-sol"),
        successor: registry.getSuccessor("openrouter:openai/gpt-5.4-nano"),
        current: registry.getSuccessor("openrouter:openai/gpt-6-luna"),
        labs: [
          "openrouter:anthropic/claude-opus-5",
          "openrouter:openai/gpt-6-luna",
          "openrouter:google/gemini-4-neon",
          "subq:subq-savant-1.4",
          "deepgram:nova-3",
        ].map((id) => registry.getLab(id)),
      }).toEqual({
        premium: "premium",
        locked: "locked",
        standard: "standard",
        successor: "openrouter:openai/gpt-6-luna",
        current: null,
        labs: ["anthropic", "openai", "google", "subq", "deepgram"],
      })
    })

    test("rejects a successor chain at load", () => {
      const doc = `
models:
  a:x: { name: A, inputModalities: [text], outputModalities: [text], supersededBy: "b:x" }
  b:x: { name: B, inputModalities: [text], outputModalities: [text], supersededBy: "c:x" }
  c:x: { name: C, inputModalities: [text], outputModalities: [text] }
`
      expect(() => parseModelRegistry(doc)).toThrow("itself superseded")
    })

    test("rejects a recommended model that is tiered or superseded", () => {
      const doc = `
models:
  a:x: { name: A, inputModalities: [text], outputModalities: [text], recommended: 1, tier: premium }
`
      expect(() => parseModelRegistry(doc)).toThrow("cannot have a tier or a successor")
    })
  })
})
