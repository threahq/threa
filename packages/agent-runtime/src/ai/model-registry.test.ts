import { describe, test, expect } from "bun:test"
import { createModelRegistry, parseModelRegistry } from "./model-registry"

describe("ModelRegistry", () => {
  const registry = createModelRegistry()

  describe("supportsVision", () => {
    test("returns true for models with image input modality", () => {
      expect(registry.supportsVision("anthropic/claude-sonnet-5")).toBe(true)
      expect(registry.supportsVision("anthropic/claude-haiku-4.5")).toBe(true)
      expect(registry.supportsVision("google/gemini-3.8-flash")).toBe(true)
      expect(registry.supportsVision("openai/gpt-5.6-sol")).toBe(true)
      expect(registry.supportsVision("openai/gpt-5.4-mini")).toBe(true)
    })
  })

  describe("isSingleRegion", () => {
    test("marks only the models declared single-region", () => {
      expect({
        savant: registry.isSingleRegion("subq/subq-savant-1.4"),
        sonnet: registry.isSingleRegion("anthropic/claude-sonnet-5"),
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
        "anthropic/claude-haiku-5.5",
        "anthropic/claude-sonnet-5.6",
        "openai/gpt-6-luna",
        "openai/gpt-6.1-terra",
        "google/gemini-3.8-flash",
        "google/gemini-4-hydrogen",
        "google/gemini-4-neon",
      ])
    })

    test("tiers, successors and labs resolve", () => {
      expect({
        premium: registry.getTier("anthropic/claude-opus-5.5"),
        locked: registry.getTier("openai/gpt-6.3-astra"),
        standard: registry.getTier("openai/gpt-6.2-sol"),
        successor: registry.getSuccessor("openai/gpt-5.4-nano"),
        current: registry.getSuccessor("openai/gpt-6-luna"),
        labs: [
          "anthropic/claude-opus-5",
          "openai/gpt-6-luna",
          "google/gemini-4-neon",
          "subq/subq-savant-1.4",
          "deepgram/nova-3",
        ].map((id) => registry.getLab(id)),
      }).toEqual({
        premium: "premium",
        locked: "locked",
        standard: "standard",
        successor: "openai/gpt-6-luna",
        current: null,
        labs: ["anthropic", "openai", "google", "subq", "deepgram"],
      })
    })

    test("rejects a successor chain at load", () => {
      const doc = `
models:
  a/x: { name: A, routes: { p: a }, inputModalities: [text], outputModalities: [text], supersededBy: "b/x" }
  b/x: { name: B, routes: { p: b }, inputModalities: [text], outputModalities: [text], supersededBy: "c/x" }
  c/x: { name: C, routes: { p: c }, inputModalities: [text], outputModalities: [text] }
`
      expect(() => parseModelRegistry(doc)).toThrow("itself superseded")
    })

    test("finds a model by any of its routes", () => {
      expect({
        direct: registry.modelIdOf("anthropic:claude-haiku-5-5"),
        openRouter: registry.modelIdOf("openrouter:anthropic/claude-haiku-5.5"),
        model: registry.modelIdOf("anthropic/claude-haiku-5.5"),
        unknown: registry.modelIdOf("openrouter:typesafe/jev-1.13"),
        visionByRoute: registry.supportsVision("anthropic:claude-haiku-5-5"),
      }).toEqual({
        direct: "anthropic/claude-haiku-5.5",
        openRouter: "anthropic/claude-haiku-5.5",
        model: "anthropic/claude-haiku-5.5",
        unknown: undefined,
        visionByRoute: true,
      })
    })

    test("rejects an id naming a provider, a model with no routes, and a route two models share", () => {
      const load = (models: string) => () => parseModelRegistry(`models:\n${models}`)
      expect(load(`  p:a/x: { name: A, inputModalities: [text], outputModalities: [text], routes: { p: x } }`)).toThrow(
        "must be lab/model"
      )
      expect(load(`  a/x: { name: A, inputModalities: [text], outputModalities: [text] }`)).toThrow("has no routes")
      expect(
        load(`  a/x: { name: A, inputModalities: [text], outputModalities: [text], routes: { openrouter: a/y } }`)
      ).toThrow("must be its own OpenRouter model id")
      expect(
        load(
          [
            `  a/x: { name: A, inputModalities: [text], outputModalities: [text], routes: { p: x } }`,
            `  a/y: { name: B, inputModalities: [text], outputModalities: [text], routes: { p: x } }`,
          ].join("\n")
        )
      ).toThrow("share the route p:x")
    })

    test("rejects a recommended model that is tiered or superseded", () => {
      const doc = `
models:
  a/x: { name: A, routes: { p: a }, inputModalities: [text], outputModalities: [text], recommended: 1, tier: premium }
`
      expect(() => parseModelRegistry(doc)).toThrow("cannot have a tier or a successor")
    })
  })
})
