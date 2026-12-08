import { describe, expect, test } from "bun:test"
import { PERSONA_ATTACHMENT_BLOCK_MAX_CHARS } from "../../config"
import {
  planPersonaKnowledge,
  PERSONA_KNOWLEDGE_FAILURE_NOTE,
  PERSONA_KNOWLEDGE_PROCESSING_NOTE,
  type PersonaKnowledgeLengths,
  type PersonaKnowledgePlan,
} from "./persona-knowledge-plan"

function lengths(overrides: Partial<PersonaKnowledgeLengths> = {}): PersonaKnowledgeLengths {
  return { fullTextChars: null, summaryChars: null, ...overrides }
}

/** The whole-body length one plan's source renders (0 for a marker-only row). */
function wholeBodyLen(item: PersonaKnowledgeLengths, plan: PersonaKnowledgePlan): number {
  switch (plan.source) {
    case "fullText":
      return item.fullTextChars ?? 0
    case "summary":
      return item.summaryChars ?? 0
    case "processingNote":
      return PERSONA_KNOWLEDGE_PROCESSING_NOTE.length
    case "failureNote":
      return PERSONA_KNOWLEDGE_FAILURE_NOTE.length
    case "marker":
      return 0
  }
}

/**
 * The content chars the plans spend against the block budget: a whole body's
 * length, a truncated body's slice (`truncateAt`), and 0 for marker-only rows.
 * Excludes the `…[truncated]` suffix and the marker sentinel — those are fixed
 * structural chrome, like the `### filename` headings, not budgeted content.
 */
function spentChars(plans: PersonaKnowledgePlan[], items: PersonaKnowledgeLengths[]): number {
  return plans.reduce((total, plan, index) => {
    if (plan.source === "marker") return total
    if (plan.truncated) return total + (plan.truncateAt ?? 0)
    return total + wholeBodyLen(items[index]!, plan)
  }, 0)
}

describe("planPersonaKnowledge — per-file selection (decision 6)", () => {
  test("full text within the inline cap → mode 'full', render whole", () => {
    const [plan] = planPersonaKnowledge([lengths({ fullTextChars: 500, summaryChars: 40 })])
    expect(plan).toEqual({ mode: "full", truncated: false, source: "fullText", truncateAt: null })
  })

  test("no full text and no summary → mode 'name_only' via the processing note", () => {
    const [plan] = planPersonaKnowledge([lengths()])
    expect(plan).toEqual({ mode: "name_only", truncated: false, source: "processingNote", truncateAt: null })
  })
})

describe("planPersonaKnowledge — cumulative block budget walk", () => {
  test("the file that crosses the budget is truncated at the remaining chars", () => {
    // Summaries carry no per-file inline cap, so they can walk the whole block
    // budget: the first summary consumes all but 100 chars, the second overruns.
    const first = PERSONA_ATTACHMENT_BLOCK_MAX_CHARS - 100
    const plans = planPersonaKnowledge([lengths({ summaryChars: first }), lengths({ summaryChars: 500 })])
    expect(plans[0]).toEqual({ mode: "summary", truncated: false, source: "summary", truncateAt: null })
    expect(plans[1]).toEqual({ mode: "summary", truncated: true, source: "summary", truncateAt: 100 })
  })

  test("budget-aware degradation: a full text that won't fit the remaining budget degrades to a WHOLE summary", () => {
    // The first file's whole summary fits and leaves only 100 chars. The second
    // file's full text (4000) overruns that remainder, but its summary (60) fits —
    // a complete summary beats a truncated full text, so it degrades, untruncated.
    const first = PERSONA_ATTACHMENT_BLOCK_MAX_CHARS - 100
    const plans = planPersonaKnowledge([
      lengths({ summaryChars: first }),
      lengths({ fullTextChars: 4000, summaryChars: 60 }),
    ])
    expect(plans[0]).toEqual({ mode: "summary", truncated: false, source: "summary", truncateAt: null })
    expect(plans[1]).toEqual({ mode: "summary", truncated: false, source: "summary", truncateAt: null })
  })

  test("a post-budget file with no summary renders the marker (name_only), never dropped", () => {
    const plans = planPersonaKnowledge([
      lengths({ summaryChars: PERSONA_ATTACHMENT_BLOCK_MAX_CHARS + 1 }),
      lengths({ fullTextChars: 3000, summaryChars: null }),
    ])
    expect(plans[1]).toEqual({ mode: "name_only", truncated: false, source: "marker", truncateAt: null })
  })
})

describe("planPersonaKnowledge — failure note (T3)", () => {
  test("content-less file with extractionFailed → the failure note (name_only), budget-accounted", () => {
    const [plan] = planPersonaKnowledge([lengths({ extractionFailed: true })])
    expect(plan).toEqual({ mode: "name_only", truncated: false, source: "failureNote", truncateAt: null })
  })
})

describe("planPersonaKnowledge — budget invariant (T1)", () => {
  test("for ANY input the spent content never exceeds the block budget and at most one file is truncated", () => {
    const rng = mulberry32(0x5eed)
    for (let iteration = 0; iteration < 500; iteration++) {
      const count = Math.floor(rng() * 6) // 0..5, the real cap
      const items: PersonaKnowledgeLengths[] = Array.from({ length: count }, () => ({
        // Draw across the whole range: absent, tiny, near-cap, and over-cap bodies.
        fullTextChars: rng() < 0.35 ? null : Math.floor(rng() * (PERSONA_ATTACHMENT_BLOCK_MAX_CHARS * 1.5)),
        summaryChars: rng() < 0.35 ? null : Math.floor(rng() * (PERSONA_ATTACHMENT_BLOCK_MAX_CHARS * 1.5)),
        extractionFailed: rng() < 0.5,
      }))
      const plans = planPersonaKnowledge(items)
      expect(plans).toHaveLength(count)
      expect(spentChars(plans, items)).toBeLessThanOrEqual(PERSONA_ATTACHMENT_BLOCK_MAX_CHARS)
      expect(plans.filter((p) => p.truncated).length).toBeLessThanOrEqual(1)
    }
  })
})

/** Tiny deterministic PRNG so the property sweep is reproducible (no test flake). */
function mulberry32(seed: number): () => number {
  let a = seed
  return () => {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
