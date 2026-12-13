import type { Querier } from "../../db"
import { OutboxRepository } from "../../lib/outbox"
import { logger } from "../../lib/logger"
import { BotRuntimeSessionLinkRepository, type BotRuntimeSessionLink } from "./repository"

export async function endSessionLinksForStreams(
  db: Querier,
  params: {
    workspaceId: string
    streamIds: readonly string[]
    cause: "stream_archived" | "doc_moved" | "agent_changed"
    botId?: string
  }
): Promise<BotRuntimeSessionLink[]> {
  const scope = { workspaceId: params.workspaceId, streamIds: params.streamIds }
  const ended =
    params.cause === "stream_archived"
      ? (await BotRuntimeSessionLinkRepository.archiveActiveByStreams(db, scope)).map((link) => ({
          ...link,
          wasActive: true,
        }))
      : await BotRuntimeSessionLinkRepository.endLiveByStreams(db, { ...scope, botId: params.botId })
  for (const link of ended) {
    if (!link.wasActive) continue
    await OutboxRepository.insert(db, "bot:session_archived", {
      workspaceId: params.workspaceId,
      botId: link.botId,
      instanceId: link.instanceId,
      runtimeSessionId: link.runtimeSessionId,
      rootStreamId: link.rootStreamId,
    })
  }
  if (ended.length > 0) {
    logger.info(
      { workspaceId: params.workspaceId, streamIds: params.streamIds, endedLinks: ended.length, cause: params.cause },
      "Ended runtime session links"
    )
  }
  return ended
}
