import type { Querier } from "../../db"
import { E2eStreamsRepository } from "../e2e-streams"
import { checkStreamAccess } from "../streams"
import { BotChannelAccessRepository } from "./repository"

export async function isStreamReadableAsOwner(
  db: Querier,
  workspaceId: string,
  botId: string,
  streamId: string
): Promise<boolean> {
  const ownerUserId = await BotChannelAccessRepository.getReadAsOwnerDelegate(db, workspaceId, botId)
  if (!ownerUserId) return false

  const readable = await checkStreamAccess(db, streamId, workspaceId, ownerUserId)
  if (!readable) return false

  return !(await E2eStreamsRepository.isE2eStream(db, workspaceId, readable.rootStreamId ?? readable.id))
}
