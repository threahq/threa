import { describe, it, expect, beforeEach } from "vitest"
import {
  getScopeResolveSeq,
  isResolvedDraftEcho,
  markDraftResolved,
  recordScopeResolved,
  resetDraftResolutionGuard,
} from "./draft-resolution-guard"

const scope = "stream:stream_1"
const draftId = "draft_1"

beforeEach(() => {
  resetDraftResolutionGuard()
})

describe("scope resolve sequence (local stale-save race)", () => {
  it("models the stale-save check: a save started before a resolve sees an advanced seq", () => {
    const observed = getScopeResolveSeq("ws_1", scope) // captured when the save began
    recordScopeResolved("ws_1", scope) // a send resolved the scope mid-save
    expect(getScopeResolveSeq("ws_1", scope) > observed).toBe(true) // → stale, drop the create
  })
})

describe("draft echo guard (id + version)", () => {
  it("drops an echo at or below the resolved version", () => {
    markDraftResolved(draftId, 3)
    expect(isResolvedDraftEcho(draftId, 2)).toBe(true)
    expect(isResolvedDraftEcho(draftId, 3)).toBe(true)
  })

  it("does NOT drop a strictly newer version (a real edit from elsewhere)", () => {
    markDraftResolved(draftId, 3)
    expect(isResolvedDraftEcho(draftId, 4)).toBe(false)
  })
})
