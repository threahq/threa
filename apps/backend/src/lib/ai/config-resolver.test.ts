import { describe, test, expect } from "bun:test"
import { createStaticConfigResolver } from "./static-config-resolver"
import { COMPONENT_PATHS } from "./config-resolver"

describe("StaticConfigResolver", () => {
  test("should reject a config type that retypes the shared fields", async () => {
    const resolver = createStaticConfigResolver()

    // @ts-expect-error -- modelId is a string on every component config
    await resolver.resolve<{ modelId: number }>(COMPONENT_PATHS.STREAM_NAMING)
  })

  test("should throw for unknown paths", async () => {
    const resolver = createStaticConfigResolver()

    await expect(resolver.resolve("unknown-component")).rejects.toThrow('Unknown config path: "unknown-component"')
  })

  test("should apply overrides", async () => {
    const resolver = createStaticConfigResolver({
      overrides: {
        "boundary-extraction": {
          modelId: "openrouter:anthropic/claude-haiku-4.5",
          temperature: 0.5,
        },
      },
    })

    const config = await resolver.resolve(COMPONENT_PATHS.BOUNDARY_EXTRACTION)
    expect(config.modelId).toBe("openrouter:anthropic/claude-haiku-4.5")
    expect(config.temperature).toBe(0.5)
    // systemPrompt should still be from defaults
    expect(config.systemPrompt).toBeDefined()
  })
})
