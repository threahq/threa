import { assertNoHeldConnection } from "@threahq/backend-common"
import type { RelevanceScorerLike } from "./relevance-scorer"
import type { RerankCandidate, RerankContext } from "./reranker"

/**
 * Stub relevance scorer for tests / `useStubAI`: no judgment, which is exactly
 * the production behaviour when the decision model is unreachable — the caller
 * keeps fusion order.
 */
export class StubRelevanceScorer implements RelevanceScorerLike {
  async score(_query: string, _candidates: RerankCandidate[], _context: RerankContext): Promise<number[] | null> {
    assertNoHeldConnection("stub:relevance-scorer.score")
    return null
  }
}

/** Stub scorer for `useStubAI` hosts that still want recall to answer: every candidate is fully relevant, so fusion order decides. */
export class StubAcceptingRelevanceScorer implements RelevanceScorerLike {
  async score(_query: string, candidates: RerankCandidate[], _context: RerankContext): Promise<number[] | null> {
    assertNoHeldConnection("stub:relevance-scorer.score")
    return candidates.map(() => 1)
  }
}
