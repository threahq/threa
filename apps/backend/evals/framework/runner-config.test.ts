import { describe, expect, test } from "bun:test"
import { getPrimaryComponentOverride } from "./runner"

describe("config runner primary override", () => {
  test("uses explicit companion fallback only for companion-backed suites", () => {
    const components = { companion: { model: "openrouter:openai/gpt-5.4-mini" } }
    expect(getPrimaryComponentOverride("persona-style", components)?.model).toBe("openrouter:openai/gpt-5.4-mini")
    expect(getPrimaryComponentOverride("brief-correction", components)?.model).toBe("openrouter:openai/gpt-5.4-mini")
    expect(getPrimaryComponentOverride("multimodal-vision", components)?.model).toBe("openrouter:openai/gpt-5.4-mini")
    expect(getPrimaryComponentOverride("stream-naming", components)).toBeUndefined()
  })
})
