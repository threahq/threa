import { registerConversationEmbeddingBackfill } from "./conversations/embedding-backfill"
import type { StreamGate } from "./host"
import type { EmbeddingServiceLike } from "./memos/embedding-service"
import { registerMemoSearchConfigBackfill } from "./memos/search-config-backfill"
import { registerMemoSourceSpanBackfill } from "./memos/source-span-backfill"
import { registerMessageEmbeddingBackfill } from "./messages/embedding-backfill"
import { registerMessageSearchConfigBackfill } from "./messages/search-config-backfill"

export function registerMemoryBackfills(deps: { embeddingService: EmbeddingServiceLike; streams: StreamGate }): void {
  registerMemoSearchConfigBackfill()
  registerMemoSourceSpanBackfill()
  registerConversationEmbeddingBackfill(deps)
  registerMessageSearchConfigBackfill()
  registerMessageEmbeddingBackfill(deps)
}
