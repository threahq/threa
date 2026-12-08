import { describe, expect, it } from "bun:test"
import { updatePreferencesSchema } from "./handlers"

describe("updatePreferencesSchema voiceSteeringWords", () => {
  it("accepts a list and trims each entry", () => {
    const parsed = updatePreferencesSchema.parse({ voiceSteeringWords: ["  Langfuse  ", "pgvector"] })
    expect(parsed.voiceSteeringWords).toEqual(["Langfuse", "pgvector"])
  })
})

describe("updatePreferencesSchema boardDefaultLens", () => {
  it("degrades a retired or unknown lens to the default instead of rejecting the PATCH", () => {
    expect(updatePreferencesSchema.parse({ boardDefaultLens: "decisions" }).boardDefaultLens).toBe("all")
    expect(updatePreferencesSchema.parse({ boardDefaultLens: "everything" }).boardDefaultLens).toBe("all")
  })
})

describe("updatePreferencesSchema accessibility.composerActionSide", () => {
  it("is omitted when not supplied, so a partial accessibility update leaves it alone", () => {
    expect(updatePreferencesSchema.parse({ accessibility: { reducedMotion: true } }).accessibility).toEqual({
      reducedMotion: true,
    })
  })
})

describe("updatePreferencesSchema code block wrapping", () => {
  it("drops overrides keyed by a language outside the registry instead of rejecting the PATCH", () => {
    expect(
      updatePreferencesSchema.parse({ codeBlockWrapOverrides: { js: "wrap", elixir: "wrap", sql: "scroll" } })
        .codeBlockWrapOverrides
    ).toEqual({ sql: "scroll" })
  })
})
