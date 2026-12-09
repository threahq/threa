import type { Querier } from "../../../../db"
import { ContextIntents, ContextRefKinds, type ContextRef } from "@threahq/types"
import { HttpError } from "../../../../lib/errors"
import type { Message } from "../../../messaging"
import { MessageRepository } from "../../../messaging"
import { StreamRepository, checkStreamAccess } from "../../../streams"
import { findThreadAnchorContext } from "../../thread-anchor-context"
import { hydrateRenderableItems } from "../renderable-items"
import type { Resolver } from "../types"

type ThreadRef = Extract<ContextRef, { kind: typeof ContextRefKinds.THREAD }>

const MAX_FETCH = 500

export const DISCUSS_WINDOW_TOTAL = 50

export const ThreadResolver: Resolver<ThreadRef> = {
  kind: ContextRefKinds.THREAD,

  canonicalKey(ref) {
    return `thread:${ref.streamId}`
  },

  async assertAccess(db, ref, userId, workspaceId) {
    const stream = await checkStreamAccess(db, ref.streamId, workspaceId, userId)
    if (!stream) {
      throw new HttpError("No access to context source stream", {
        status: 403,
        code: "CONTEXT_SOURCE_FORBIDDEN",
      })
    }
  },

  async fetch(db, workspaceId, ref, options) {
    const stream = await StreamRepository.findById(db, workspaceId, ref.streamId)
    if (!stream) {
      throw new HttpError("Context source stream not found", { status: 404, code: "CONTEXT_SOURCE_NOT_FOUND" })
    }

    const useDiscussWindow = options?.intent === ContextIntents.DISCUSS_THREAD
    const messages = useDiscussWindow
      ? await fetchDiscussWindow(db, workspaceId, ref)
      : await MessageRepository.list(db, workspaceId, ref.streamId, { limit: MAX_FETCH })

    const anchored = useDiscussWindow ? messages : await applyAnchors(db, workspaceId, messages, ref)

    const root = await findThreadAnchorContext(db, stream)
    const withRoot = root && !anchored.some((m) => m.id === root.id) ? [root, ...anchored] : anchored

    const hydrated = await hydrateRenderableItems(db, stream.workspaceId, withRoot)
    const tail = hydrated.items[hydrated.items.length - 1]

    const focalMessageId =
      useDiscussWindow && ref.originMessageId && messages.some((m) => m.id === ref.originMessageId)
        ? ref.originMessageId
        : null

    return {
      ...hydrated,
      tailMessageId: tail?.messageId ?? null,
      focalMessageId,
      viewport: null,
      sourceStreamId: ref.streamId,
    }
  },
}

async function fetchDiscussWindow(db: Querier, workspaceId: string, ref: ThreadRef): Promise<Message[]> {
  if (!ref.originMessageId) {
    return MessageRepository.list(db, workspaceId, ref.streamId, { limit: DISCUSS_WINDOW_TOTAL })
  }

  const surrounding = await MessageRepository.findSurrounding(
    db,
    workspaceId,
    ref.originMessageId,
    ref.streamId,
    DISCUSS_WINDOW_TOTAL,
    DISCUSS_WINDOW_TOTAL
  )
  if (surrounding.length === 0) {
    return MessageRepository.list(db, workspaceId, ref.streamId, { limit: DISCUSS_WINDOW_TOTAL })
  }

  const targetIdx = surrounding.findIndex((m) => m.id === ref.originMessageId)
  if (targetIdx < 0) {
    return MessageRepository.list(db, workspaceId, ref.streamId, { limit: DISCUSS_WINDOW_TOTAL })
  }

  const beforeAvailable = targetIdx
  const afterAvailable = surrounding.length - 1 - targetIdx
  const halfBefore = Math.floor((DISCUSS_WINDOW_TOTAL - 1) / 2)
  const halfAfter = DISCUSS_WINDOW_TOTAL - 1 - halfBefore

  let takeBefore = Math.min(beforeAvailable, halfBefore)
  let takeAfter = Math.min(afterAvailable, halfAfter)
  const remaining = DISCUSS_WINDOW_TOTAL - 1 - takeBefore - takeAfter
  if (remaining > 0) {
    const extraAfter = Math.min(remaining, afterAvailable - takeAfter)
    takeAfter += extraAfter
    const extraBefore = Math.min(remaining - extraAfter, beforeAvailable - takeBefore)
    takeBefore += extraBefore
  }

  return surrounding.slice(targetIdx - takeBefore, targetIdx + takeAfter + 1)
}

async function applyAnchors<T extends { id: string; sequence: bigint; streamId?: string }>(
  db: Querier,
  workspaceId: string,
  messages: T[],
  ref: ThreadRef
): Promise<T[]> {
  if (!ref.fromMessageId && !ref.toMessageId) return messages

  const fromIdx = ref.fromMessageId ? messages.findIndex((m) => m.id === ref.fromMessageId) : 0
  const toIdx = ref.toMessageId ? messages.findIndex((m) => m.id === ref.toMessageId) : messages.length - 1

  if (ref.fromMessageId && fromIdx < 0) {
    await assertAnchorExists(db, workspaceId, ref.streamId, ref.fromMessageId, "fromMessageId")
  }
  if (ref.toMessageId && toIdx < 0) {
    await assertAnchorExists(db, workspaceId, ref.streamId, ref.toMessageId, "toMessageId")
  }

  const [lo, hi] = fromIdx <= toIdx ? [fromIdx, toIdx] : [toIdx, fromIdx]
  return messages.slice(lo, hi + 1)
}

async function assertAnchorExists(
  db: Querier,
  workspaceId: string,
  streamId: string,
  anchorId: string,
  label: "fromMessageId" | "toMessageId"
): Promise<never> {
  const anchor = await MessageRepository.findById(db, workspaceId, anchorId)
  const existsInStream = anchor !== null && anchor.streamId === streamId && !anchor.deletedAt
  if (!existsInStream) {
    throw new HttpError(`${label} anchor not found in this stream`, {
      status: 422,
      code: "CONTEXT_ANCHOR_NOT_FOUND",
    })
  }
  throw new HttpError(`${label} anchor exists but predates the fetched window (MAX_FETCH=${MAX_FETCH})`, {
    status: 422,
    code: "CONTEXT_ANCHOR_OUT_OF_WINDOW",
  })
}
