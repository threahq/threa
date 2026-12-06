import { logger } from "@threahq/backend-common"
import type { EmbeddingServiceLike, EmbeddingContext } from "./embedding-service"

const STUB_EMBEDDING_DIMENSION = 1536

export class StubEmbeddingService implements EmbeddingServiceLike {
  async embed(_text: string, _context?: EmbeddingContext): Promise<number[]> {
    logger.debug("Stub embedding service - returning zero vector")
    return new Array(STUB_EMBEDDING_DIMENSION).fill(0)
  }

  async embedBatch(texts: string[], _context?: EmbeddingContext): Promise<number[][]> {
    logger.debug({ count: texts.length }, "Stub embedding service - returning zero vectors")
    return texts.map(() => new Array(STUB_EMBEDDING_DIMENSION).fill(0))
  }
}
