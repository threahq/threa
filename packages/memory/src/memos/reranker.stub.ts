import { assertNoHeldConnection } from "@threahq/backend-common"
import type { RerankerLike, RerankCandidate, RerankContext } from "./reranker"

export class StubReranker implements RerankerLike {
  async rerank(_query: string, candidates: RerankCandidate[], _context: RerankContext): Promise<number[]> {
    assertNoHeldConnection("stub:reranker.rerank")
    return Array.from({ length: candidates.length }, (_, i) => i)
  }
}
