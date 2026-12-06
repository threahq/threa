import { registerMemoryBackfills, type EmbeddingServiceLike, type StreamGate } from "@threahq/memory"
import { registerAttachmentExtractionSearchConfigBackfill } from "./features/attachments"
import { registerLinkFaviconsBackfill, type LinkFaviconService } from "./features/link-previews"
import { registerMemoDeletedSourcesBackfill, registerMessageEmbeddingBackfill } from "./features/memos"
import { registerMentionBackfill } from "./features/mentions"
import { registerMessageReferencePinsBackfill, registerMessageSearchConfigBackfill } from "./features/messaging"
import { registerStreamContextBackfill } from "./features/stream-context"
import { registerStreamMessageCountBackfill, registerStreamMessageOrdinalBackfill } from "./features/streams"
import { registerGithubInstallationBackfill, type WorkspaceIntegrationService } from "./features/workspace-integrations"

export interface ThreaBackfillDeps {
  embeddingService: EmbeddingServiceLike
  streams: StreamGate
  workspaceIntegrationService: WorkspaceIntegrationService
  linkFaviconService: LinkFaviconService
}

export function registerThreaBackfills(deps: ThreaBackfillDeps): void {
  registerMentionBackfill()
  registerMessageReferencePinsBackfill()
  registerMessageSearchConfigBackfill()
  registerStreamMessageCountBackfill()
  registerStreamMessageOrdinalBackfill()
  registerMemoryBackfills({ embeddingService: deps.embeddingService, streams: deps.streams })
  registerMemoDeletedSourcesBackfill()
  registerAttachmentExtractionSearchConfigBackfill()
  registerStreamContextBackfill()
  registerMessageEmbeddingBackfill({ embeddingService: deps.embeddingService })
  registerGithubInstallationBackfill({ workspaceIntegrationService: deps.workspaceIntegrationService })
  registerLinkFaviconsBackfill({ linkFaviconService: deps.linkFaviconService })
}
