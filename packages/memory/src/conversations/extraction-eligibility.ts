import type { Querier } from "@threahq/backend-common"
import { threadOpeningId } from "@threahq/record"
import { AuthorTypes, StreamTypes, type AuthorType, type StreamType } from "@threahq/types"
import type { RecordStream } from "@threahq/record"
import type { StreamGate } from "../host"

export type PlacementStream = Pick<RecordStream, "id" | "workspaceId" | "type" | "parentAnchorId">

export function isClusteredAuthorType(authorType: AuthorType | string): boolean {
  return authorType === AuthorTypes.USER
}

export function isClusteredStreamType(streamType: StreamType | string): boolean {
  return streamType !== StreamTypes.SCRATCHPAD && streamType !== StreamTypes.ASIDE
}

export function isMessageAnchoredThread(stream: Pick<RecordStream, "type" | "parentAnchorId">): boolean {
  return threadOpeningId(stream) !== null
}

export async function undeclaredSendPlacement(
  db: Querier,
  streams: StreamGate,
  params: { workspaceId: string; stream: PlacementStream; authorType: AuthorType | string }
): Promise<"thread" | "clustered" | null> {
  const { workspaceId, stream, authorType } = params
  if (!isClusteredAuthorType(authorType)) return null
  const thread = isMessageAnchoredThread(stream)
  if (!thread && !isClusteredStreamType(stream.type)) return null
  if (await streams.isSealed(db, workspaceId, stream.id)) return null
  return thread ? "thread" : "clustered"
}
