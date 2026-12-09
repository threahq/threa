import type { Querier } from "../../db"
import { StreamRepository } from "../streams"
import { SearchRepository } from "./repository"
import type { SearchFilters } from "@threahq/memory"

export async function resolveInFilterStreamIds(
  db: Querier,
  workspaceId: string,
  userId: string,
  inIds: string[]
): Promise<string[]> {
  const streamIds = inIds.filter((id) => !id.startsWith("usr_"))
  const dmUserIds = inIds.filter((id) => id.startsWith("usr_"))

  if (dmUserIds.length > 0) {
    const dmPeers = await StreamRepository.listDmPeersForMember(db, workspaceId, userId)
    const streamIdByPeer = new Map(dmPeers.map((peer) => [peer.userId, peer.streamId]))
    for (const dmUserId of dmUserIds) {
      const dmStreamId = streamIdByPeer.get(dmUserId)
      if (dmStreamId) streamIds.push(dmStreamId)
    }
  }

  return SearchRepository.expandStreamIdsWithThreads(db, workspaceId, streamIds)
}

export async function resolveUserAccessibleStreamIds(
  db: Querier,
  workspaceId: string,
  userId: string,
  filters: SearchFilters
): Promise<string[]> {
  return SearchRepository.getAccessibleStreamsWithMembers(db, {
    workspaceId,
    userId,
    userIds: filters.userIds,
    streamTypes: filters.streamTypes,
    archiveStatus: filters.archiveStatus,
  })
}
