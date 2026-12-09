import type { Querier } from "../../../../db"
import { ContextRefKinds, type ViewportContextRef } from "@threahq/types"
import { HttpError } from "../../../../lib/errors"
import type { Message } from "../../../messaging"
import { MessageRepository } from "../../../messaging"
import { StreamRepository, checkStreamAccess, type Stream } from "../../../streams"
import { findThreadAnchorContext } from "../../thread-anchor-context"
import { VIEWPORT_WINDOW_PAD, VIEWPORT_WINDOW_TOTAL } from "../config"
import { hydrateRenderableItems } from "../renderable-items"
import type { Resolver } from "../types"

export const CONTEXT_VIEWPORT_GONE = "CONTEXT_VIEWPORT_GONE"

export interface ViewportWindow {
  stream: Stream
  visible: Message[]
  window: Message[]
  root: Message | null
}

export async function resolveViewportWindow(
  db: Querier,
  stream: Stream,
  ref: ViewportContextRef
): Promise<ViewportWindow | null> {
  const byId = await MessageRepository.findByIds(db, stream.workspaceId, ref.visibleMessageIds)
  const inHost = [...byId.values()]
    .filter((m) => m.streamId === ref.streamId && m.deletedAt === null)
    .sort((a, b) => Number(a.sequence - b.sequence))
  const anchor = await findThreadAnchorContext(db, stream)
  const anchorVisible = anchor !== null && ref.visibleMessageIds.includes(anchor.id)
  if (inHost.length === 0 && !anchorVisible) return null

  const window =
    inHost.length > 0 ? await fetchPaddedWindow(db, stream.workspaceId, ref.streamId, inHost, ref.capturedAt) : []
  const root = anchor && !window.some((m) => m.id === anchor.id) ? anchor : null
  const visible = anchorVisible && root ? [root, ...inHost] : inHost
  return { stream, visible, window, root }
}

export const ViewportResolver: Resolver<ViewportContextRef> = {
  kind: ContextRefKinds.VIEWPORT,

  canonicalKey(ref) {
    return `viewport:${ref.streamId}`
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

  async fetch(db, workspaceId, ref) {
    const stream = await StreamRepository.findById(db, workspaceId, ref.streamId)
    if (!stream) {
      throw new HttpError("Context source stream not found", { status: 404, code: "CONTEXT_SOURCE_NOT_FOUND" })
    }
    const expanded = await resolveViewportWindow(db, stream, ref)
    if (!expanded) {
      throw new HttpError("None of the messages on screen when the aside was opened still exist", {
        status: 410,
        code: CONTEXT_VIEWPORT_GONE,
      })
    }

    const { visible, window, root } = expanded
    const hydrated = await hydrateRenderableItems(db, stream.workspaceId, root ? [root, ...window] : window)
    const tail = hydrated.items[hydrated.items.length - 1]
    const inWindow = new Set(window.map((m) => m.id))
    if (root) inWindow.add(root.id)

    return {
      ...hydrated,
      tailMessageId: tail?.messageId ?? null,
      focalMessageId: null,
      viewport: {
        visibleMessageIds: visible.filter((m) => inWindow.has(m.id)).map((m) => m.id),
        capturedAt: ref.capturedAt,
      },
      sourceStreamId: ref.streamId,
    }
  },
}

async function fetchPaddedWindow(
  db: Querier,
  workspaceId: string,
  streamId: string,
  visible: Message[],
  capturedAt: string
): Promise<Message[]> {
  const first = visible[0]
  const last = visible[visible.length - 1]
  const surrounding = await MessageRepository.findSurrounding(
    db,
    workspaceId,
    first.id,
    streamId,
    VIEWPORT_WINDOW_PAD,
    VIEWPORT_WINDOW_TOTAL - 1
  )
  const lastIdx = surrounding.findIndex((m) => m.id === last.id)
  const capturedAtMs = Date.parse(capturedAt)
  const before = lastIdx >= 0 ? surrounding.slice(0, lastIdx + 1) : surrounding
  const after =
    lastIdx >= 0
      ? surrounding
          .slice(lastIdx + 1)
          .filter((m) => m.createdAt.getTime() <= capturedAtMs)
          .slice(0, VIEWPORT_WINDOW_PAD)
      : []
  return [...before, ...after].slice(0, VIEWPORT_WINDOW_TOTAL)
}
