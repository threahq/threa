import type { Querier } from "../../db"
import { OutboxRepository } from "../../lib/outbox"
import { RewrapNotificationsRepository } from "./rewrap-notifications-repository"

export const REWRAP_SOCKET_REEMIT_MS = 5 * 60 * 1000

export async function emitRewrapSocketNudge(
  tx: Querier,
  params: { workspaceId: string; rootStreamId: string; ownerUserId: string }
): Promise<boolean> {
  const claimed = await RewrapNotificationsRepository.claimSocketNudge(tx, {
    workspaceId: params.workspaceId,
    rootStreamId: params.rootStreamId,
    reemitMs: REWRAP_SOCKET_REEMIT_MS,
  })
  if (!claimed) return false
  await OutboxRepository.insert(tx, "e2e:rewrap_needed", {
    workspaceId: params.workspaceId,
    targetUserId: params.ownerUserId,
    rootStreamId: params.rootStreamId,
  })
  return true
}
