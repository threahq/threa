import type { Pool } from "pg"
import { withClient, type Querier } from "../../../db"
import { ContextIntents, ContextRefKinds, type ContextIntent, type ContextRefKind } from "@threahq/types"
import { HttpError } from "../../../lib/errors"
import { StreamRepository, checkStreamAccess } from "../../streams"
import { MessageRepository } from "../../messaging"
import { ConversationRepository } from "@threahq/memory"
import { logger } from "../../../lib/logger"
import { ContextBagRepository } from "./repository"
import { assertRefAccess } from "./registry"
import { DISCUSS_WINDOW_TOTAL } from "./resolvers/thread-resolver"
import { CONVERSATION_WINDOW_TOTAL } from "./resolvers/conversation-resolver"
import { resolveViewportWindow } from "./resolvers/viewport-resolver"

export interface ContextRefSource {
  streamId: string
  displayName: string | null
  slug: string | null
  type: string
  itemCount: number
}

export interface EnrichedContextRef {
  kind: ContextRefKind
  streamId: string
  conversationId: string | null
  fromMessageId: string | null
  toMessageId: string | null
  originMessageId: string | null
  source: ContextRefSource
}

export interface StreamContextBagResponse {
  bag: {
    id: string
    intent: ContextIntent
  } | null
  refs: EnrichedContextRef[]
}

export interface FetchStreamBagOptions {
  skipAccessCheck?: boolean
}

export function fetchStreamBagOnOneConnection(
  pool: Pool,
  params: { workspaceId: string; streamId: string; userId: string }
): Promise<StreamContextBagResponse> {
  return withClient(pool, (db) => fetchStreamBag(db, params))
}

export async function fetchStreamBag(
  db: Querier,
  params: {
    workspaceId: string
    streamId: string
    userId: string
  },
  options: FetchStreamBagOptions = {}
): Promise<StreamContextBagResponse> {
  const { workspaceId, streamId, userId } = params

  if (!options.skipAccessCheck) {
    const stream = await checkStreamAccess(db, streamId, workspaceId, userId)
    if (!stream) {
      throw new HttpError("No access to stream", { status: 403, code: "STREAM_FORBIDDEN" })
    }
  }

  const bag = await ContextBagRepository.findByStream(db, workspaceId, streamId)
  if (!bag) {
    return { bag: null, refs: [] }
  }

  const visibleRefs = (
    await Promise.all(
      bag.refs.map(async (ref) => {
        try {
          await assertRefAccess(db, ref, userId, workspaceId)
          return ref
        } catch (err) {
          if (err instanceof HttpError && err.status === 403) {
            logger.info(
              { workspaceId, streamId, refKind: ref.kind, refStreamId: ref.streamId, code: err.code },
              "context-bag: dropping ref the caller can no longer read"
            )
            return null
          }
          throw err
        }
      })
    )
  ).filter((r): r is (typeof bag.refs)[number] => r !== null)

  const conversationIds = [
    ...new Set(visibleRefs.flatMap((r) => (r.kind === ContextRefKinds.CONVERSATION ? [r.conversationId] : []))),
  ]
  const conversations = conversationIds.length
    ? await ConversationRepository.findByIds(db, workspaceId, conversationIds)
    : []
  const conversationById = new Map(conversations.map((c) => [c.id, c]))

  const effectiveStreamId = (ref: (typeof visibleRefs)[number]): string | null =>
    ref.kind === ContextRefKinds.CONVERSATION
      ? (conversationById.get(ref.conversationId)?.streamId ?? null)
      : ref.streamId

  const refStreamIds = [...new Set(visibleRefs.map(effectiveStreamId).filter((id): id is string => id !== null))]
  const [sourceStreams, itemCounts] = await Promise.all([
    StreamRepository.findByIds(db, workspaceId, refStreamIds),
    MessageRepository.countByStreams(db, workspaceId, refStreamIds),
  ])
  const streamById = new Map(sourceStreams.map((s) => [s.id, s]))

  const isWindowedIntent = bag.intent === ContextIntents.DISCUSS_THREAD || bag.intent === ContextIntents.ASIDE

  const enriched: EnrichedContextRef[] = []
  for (const ref of visibleRefs) {
    const srcId = effectiveStreamId(ref)
    if (!srcId) continue
    const sourceStream = streamById.get(srcId)
    if (!sourceStream) continue

    let itemCount: number
    let conversationId: string | null = null
    if (ref.kind === ContextRefKinds.CONVERSATION) {
      conversationId = ref.conversationId
      const memberCount = conversationById.get(ref.conversationId)?.messageIds.length ?? 0
      itemCount = isWindowedIntent ? Math.min(memberCount, CONVERSATION_WINDOW_TOTAL) : memberCount
    } else if (ref.kind === ContextRefKinds.VIEWPORT) {
      const expanded = await resolveViewportWindow(db, sourceStream, ref)
      itemCount = expanded ? expanded.window.length + (expanded.root ? 1 : 0) : 0
    } else {
      const totalCount = itemCounts.get(srcId) ?? 0
      itemCount = isWindowedIntent ? Math.min(totalCount, DISCUSS_WINDOW_TOTAL) : totalCount
    }

    enriched.push({
      kind: ref.kind,
      streamId: sourceStream.id,
      conversationId,
      fromMessageId: ref.kind === ContextRefKinds.THREAD ? (ref.fromMessageId ?? null) : null,
      toMessageId: ref.kind === ContextRefKinds.THREAD ? (ref.toMessageId ?? null) : null,
      originMessageId: ref.kind === ContextRefKinds.VIEWPORT ? null : (ref.originMessageId ?? null),
      source: {
        streamId: sourceStream.id,
        displayName: sourceStream.displayName ?? null,
        slug: sourceStream.slug ?? null,
        type: sourceStream.type,
        itemCount,
      },
    })
  }

  return {
    bag: { id: bag.id, intent: bag.intent },
    refs: enriched,
  }
}
