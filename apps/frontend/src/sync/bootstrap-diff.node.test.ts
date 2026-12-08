import { describe, it, expect } from "vitest"
import { diffRows, diffSingleton, semanticEqual } from "./bootstrap-diff"

describe("bootstrap diff", () => {
  it("equal rows differing only in _cachedAt are unchanged", () => {
    const existing = { id: "stream_1", name: "General", _cachedAt: 1 }
    const candidate = { id: "stream_1", name: "General", _cachedAt: 999 }
    const result = diffRows(new Map([[existing.id, existing]]), [candidate])
    expect(result.toWrite).toEqual([])
    expect(result.skipped).toBe(1)
    expect(result.merged[0]).toBe(existing)
  })

  it("a nullable field omitted by the wire shape equals the cached null and never ping-pongs", () => {
    // The socket mirror writes the row without the key; the bootstrap apply
    // writes it with `parentAnchorId: null`. Either order must read as
    // unchanged, or the two writers rewrite each other's row once per load.
    const socketShaped = { id: "stream_1", name: "General" }
    const bootstrapShaped = { id: "stream_1", name: "General", parentAnchorId: null }
    expect(semanticEqual(socketShaped, bootstrapShaped)).toBe(true)
    expect(semanticEqual(bootstrapShaped, socketShaped)).toBe(true)
    expect(diffRows(new Map([["stream_1", socketShaped]]), [bootstrapShaped]).toWrite).toEqual([])
    expect(diffRows(new Map([["stream_1", bootstrapShaped]]), [socketShaped]).toWrite).toEqual([])
  })

  it("a nested payload change is detected", () => {
    const existing = { id: "stream_1", lastMessagePreview: { content: "hi", authorId: "usr_1" }, _cachedAt: 1 }
    const candidate = { id: "stream_1", lastMessagePreview: { content: "hey", authorId: "usr_1" }, _cachedAt: 1 }
    const result = diffRows(new Map([["stream_1", existing]]), [candidate])
    expect(result.toWrite).toEqual([candidate])
    expect(result.merged[0]).toBe(candidate)
    expect(result.skipped).toBe(0)
  })

  it("a row absent from existing is always written", () => {
    const candidate = { id: "stream_new", name: "New" }
    const result = diffRows(new Map(), [candidate])
    expect(result).toEqual({ toWrite: [candidate], merged: [candidate], skipped: 0 })
  })

  it("diffSingleton reports write:false and returns the existing object", () => {
    const existing = { id: "ws_1", config: { preset: "default" }, _cachedAt: 1 }
    const candidate = { id: "ws_1", config: { preset: "default" }, _cachedAt: 42 }
    const result = diffSingleton(existing, candidate)
    expect(result.write).toBe(false)
    expect(result.merged).toBe(existing)
    expect(diffSingleton(undefined, candidate)).toEqual({ write: true, merged: candidate })
  })
})
