import { describe, expect, it } from "bun:test"
import { appendBagToSystemPrompt } from "./prompt"
import type { ResolvedBag } from "./resolve"
import { ContextIntents } from "@threahq/types"

function makeBag(overrides: Partial<ResolvedBag> = {}): ResolvedBag {
  return {
    bagId: "sca_1",
    intent: ContextIntents.DISCUSS_THREAD,
    stable: "STABLE REGION",
    delta: "",
    items: [],
    refs: [],
    nextSnapshot: { renderedAt: "2026-04-22T09:00:00Z", items: [], tailMessageId: null },
    ...overrides,
  }
}

describe("appendBagToSystemPrompt", () => {
  const base = { stable: "You are Ariadne.", volatile: "## Current Time\n\n10:00" }

  // The bag's two regions straddle the cache boundary: the append-only stable
  // region joins the cached prefix, the per-turn delta stays outside it.
  it("routes the stable region into the cached half and the delta into the volatile half", () => {
    expect(appendBagToSystemPrompt(base, makeBag({ delta: "## Since last turn\n- msg_x edited" }))).toEqual({
      stable: "You are Ariadne.\n\nSTABLE REGION",
      volatile: "## Current Time\n\n10:00\n\n## Since last turn\n- msg_x edited",
    })
  })
})
