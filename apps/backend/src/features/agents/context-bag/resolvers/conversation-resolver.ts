import { ContextRefKinds, type ConversationContextRef } from "@threahq/types"
import { HttpError } from "../../../../lib/errors"
import { MessageRepository } from "../../../messaging"
import { ConversationRepository } from "@threahq/memory"
import { checkStreamAccess } from "../../../streams"
import { hydrateRenderableItems } from "../renderable-items"
import type { Resolver } from "../types"

export const CONVERSATION_WINDOW_TOTAL = 50

export const ConversationResolver: Resolver<ConversationContextRef> = {
  kind: ContextRefKinds.CONVERSATION,

  canonicalKey(ref) {
    return `conversation:${ref.conversationId}`
  },

  async assertAccess(db, ref, userId, workspaceId) {
    const [conversation] = await ConversationRepository.findByIds(db, workspaceId, [ref.conversationId])
    if (!conversation) {
      throw new HttpError("No access to context source conversation", {
        status: 403,
        code: "CONTEXT_SOURCE_FORBIDDEN",
      })
    }
    const stream = await checkStreamAccess(db, conversation.streamId, workspaceId, userId)
    if (!stream) {
      throw new HttpError("No access to context source conversation", {
        status: 403,
        code: "CONTEXT_SOURCE_FORBIDDEN",
      })
    }
  },

  async fetch(db, workspaceId, ref) {
    const [conversation] = await ConversationRepository.findByIds(db, workspaceId, [ref.conversationId])
    if (!conversation) {
      throw new HttpError("Context source conversation not found", {
        status: 404,
        code: "CONTEXT_SOURCE_NOT_FOUND",
      })
    }

    const orderedIds = [...conversation.messageIds].sort()
    const focalIdIdx = ref.originMessageId ? orderedIds.indexOf(ref.originMessageId) : -1
    const candidateIds = windowAround(orderedIds, focalIdIdx, CONVERSATION_WINDOW_TOTAL * 2)

    const byId = await MessageRepository.findByIds(db, workspaceId, candidateIds)
    const ordered = [...byId.values()]
      .filter((m) => m.deletedAt === null)
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id))

    const focalIdx = ref.originMessageId ? ordered.findIndex((m) => m.id === ref.originMessageId) : -1
    const windowed = windowAround(ordered, focalIdx, CONVERSATION_WINDOW_TOTAL)

    const hydrated = await hydrateRenderableItems(db, workspaceId, windowed)
    const tail = hydrated.items[hydrated.items.length - 1]
    const focalMessageId =
      ref.originMessageId && windowed.some((m) => m.id === ref.originMessageId) ? ref.originMessageId : null

    return {
      ...hydrated,
      tailMessageId: tail?.messageId ?? null,
      focalMessageId,
      viewport: null,
      sourceStreamId: conversation.streamId,
    }
  },
}

function windowAround<T>(ordered: T[], focalIdx: number, total: number): T[] {
  if (ordered.length <= total) return ordered
  if (focalIdx < 0) return ordered.slice(ordered.length - total)

  const beforeAvailable = focalIdx
  const afterAvailable = ordered.length - 1 - focalIdx
  const halfBefore = Math.floor((total - 1) / 2)
  const halfAfter = total - 1 - halfBefore

  let takeBefore = Math.min(beforeAvailable, halfBefore)
  let takeAfter = Math.min(afterAvailable, halfAfter)
  const remaining = total - 1 - takeBefore - takeAfter
  if (remaining > 0) {
    const extraAfter = Math.min(remaining, afterAvailable - takeAfter)
    takeAfter += extraAfter
    const extraBefore = Math.min(remaining - extraAfter, beforeAvailable - takeBefore)
    takeBefore += extraBefore
  }

  return ordered.slice(focalIdx - takeBefore, focalIdx + takeAfter + 1)
}
