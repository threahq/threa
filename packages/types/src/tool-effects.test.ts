import { describe, test, expect } from "bun:test"
import { guardedToolsMissingFromMutating, resolveToolEffects, EFFECT_LABEL_MAX_CHARS } from "./tool-effects"

describe("MUTATING_TOOLS", () => {
  test("every guarded tool is mutating", () => {
    expect(guardedToolsMissingFromMutating()).toEqual([])
  })
})

describe("resolveToolEffects", () => {
  test("an empty declaration wins over the mutating fallback", () => {
    expect(resolveToolEffects("update_user_settings", [])).toEqual([])
  })

  test("a mutating tool that declares nothing gets the shapeless fallback", () => {
    expect(resolveToolEffects("save_memo", undefined)).toEqual([{ kind: "other" }])
  })

  test("a non-mutating tool gets no effects", () => {
    expect(resolveToolEffects("send_message", undefined)).toEqual([])
  })

  test("truncates every tool-supplied string, target included", () => {
    const long = "x".repeat(EFFECT_LABEL_MAX_CHARS + 40)
    const capped = "x".repeat(EFFECT_LABEL_MAX_CHARS)
    expect(
      resolveToolEffects("save_memo", [{ kind: "memo", label: long, target: long, before: long, after: long }])
    ).toEqual([{ kind: "memo", label: capped, target: capped, before: capped, after: capped }])
  })
})
