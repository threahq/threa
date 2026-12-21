import { expect, it } from "vitest"
import * as icons from "./icons"

it("names each glyph once, so one glyph keeps one meaning", () => {
  const namesByGlyph = new Map<unknown, string[]>()
  for (const [name, glyph] of Object.entries(icons)) {
    namesByGlyph.set(glyph, [...(namesByGlyph.get(glyph) ?? []), name])
  }

  expect([...namesByGlyph.values()].filter((names) => names.length > 1)).toEqual([])
})
