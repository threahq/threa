import { describe, expect, it } from "vitest"
import { createStableSelect, shareById, shareMap } from "./structural-sharing"

const row = (id: string, preview: string) => ({ id, lastMessagePreview: { content: preview } })

describe("shareById", () => {
  it("returns the previous array when a rebuild changed nothing", () => {
    const prev = [row("a", "one"), row("b", "two")]
    expect(shareById(prev, [row("a", "one"), row("b", "two")])).toBe(prev)
  })

  it("keeps unchanged rows and replaces only the changed one", () => {
    const prev = [row("a", "one"), row("b", "two")]
    const next = [row("a", "one"), row("b", "three")]
    const shared = shareById(prev, next)
    expect(shared[0]).toBe(prev[0])
    expect(shared[1]).not.toBe(prev[1])
    expect(shared).toEqual(next)
  })
})

describe("shareMap", () => {
  it("returns the previous map when keys and values are deep-equal", () => {
    const prev = new Map([["a", { ids: ["x"] }]])
    expect(shareMap(prev, new Map([["a", { ids: ["x"] }]]))).toBe(prev)
  })
})

describe("createStableSelect", () => {
  const pick = (entry: { stream: { id: string; messageCount: number } }) => ({ stream: { id: entry.stream.id } })

  it("returns the slice it held while the picked fields are unchanged", () => {
    const select = createStableSelect(pick)
    const first = select({ stream: { id: "s", messageCount: 1 } })
    expect(select({ stream: { id: "s", messageCount: 2 } })).toBe(first)
  })
})
