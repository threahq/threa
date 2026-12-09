import { assertNoHeldConnection } from "@threahq/backend-common"
import type { RelevanceScorerLike } from "./relevance-scorer"
import type { RerankCandidate, RerankContext } from "./reranker"

export class StubRelevanceScorer implements RelevanceScorerLike {
  async score(_query: string, _candidates: RerankCandidate[], _context: RerankContext): Promise<number[] | null> {
    assertNoHeldConnection("stub:relevance-scorer.score")
    return null
  }
}

export class StubAcceptingRelevanceScorer implements RelevanceScorerLike {
  async score(_query: string, candidates: RerankCandidate[], _context: RerankContext): Promise<number[] | null> {
    assertNoHeldConnection("stub:relevance-scorer.score")
    return candidates.map(() => 1)
  }
}
