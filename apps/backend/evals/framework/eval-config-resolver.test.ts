import { describe, test, expect } from "bun:test"
import { createEvalConfigResolver, convertYamlOverrides } from "./eval-config-resolver"
import { createStaticConfigResolver } from "../../src/lib/ai/static-config-resolver"
import { COMPONENT_PATHS } from "../../src/lib/ai/config-resolver"

describe("EvalConfigResolver", () => {
  test("should apply overrides on top of base", async () => {
    const base = createStaticConfigResolver()
    const resolver = createEvalConfigResolver({
      base,
      overrides: {
        "boundary-extraction": {
          modelId: "openrouter:anthropic/claude-haiku-4.5",
          temperature: 0.1,
        },
      },
    })

    const config = await resolver.resolve(COMPONENT_PATHS.BOUNDARY_EXTRACTION)
    expect(config.modelId).toBe("openrouter:anthropic/claude-haiku-4.5")
    expect(config.temperature).toBe(0.1)
    // systemPrompt should still come from base
    expect(config.systemPrompt).toBeDefined()
  })
})

describe("convertYamlOverrides", () => {
  test("should convert YAML field names to ConfigResolver format", () => {
    const yamlOverrides = {
      companion: {
        model: "openrouter:anthropic/claude-sonnet-4.5",
        temperature: 0.8,
        prompt: "You are a helpful assistant",
      },
    }

    const converted = convertYamlOverrides(yamlOverrides)

    expect(converted.companion).toEqual({
      modelId: "openrouter:anthropic/claude-sonnet-4.5",
      temperature: 0.8,
      systemPrompt: "You are a helpful assistant",
    })
  })
})
