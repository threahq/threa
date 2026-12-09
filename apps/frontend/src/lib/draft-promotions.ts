import type { CachedEvent } from "@/db"
import type { Stream } from "@threahq/types"
import { workspaceScopedKey } from "@/lib/workspace-scoped-key"

export interface DraftPromotion {
  draftId: string
  realStreamId: string
  workspaceId: string
  events?: CachedEvent[]
  stream?: Stream
}

type Listener = (promotion: DraftPromotion) => void

const listeners = new Set<Listener>()
const promotionsByDraftId = new Map<string, DraftPromotion>()
const promotionsByRealStreamId = new Map<string, DraftPromotion>()

export function onDraftPromoted(listener: Listener): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function getPromotedStreamId(workspaceId: string, draftId: string): string | null {
  return promotionsByDraftId.get(workspaceScopedKey(workspaceId, draftId))?.realStreamId ?? null
}

export function getDraftPromotionSource(workspaceId: string, realStreamId: string): string | null {
  return promotionsByRealStreamId.get(workspaceScopedKey(workspaceId, realStreamId))?.draftId ?? null
}

export function getDraftPromotionEvents(workspaceId: string, streamId: string): CachedEvent[] | null {
  const key = workspaceScopedKey(workspaceId, streamId)
  const promotion = promotionsByRealStreamId.get(key) ?? promotionsByDraftId.get(key)
  return promotion?.events && promotion.events.length > 0 ? promotion.events : null
}

export function getDraftPromotionStream(workspaceId: string, realStreamId: string): Stream | null {
  return promotionsByRealStreamId.get(workspaceScopedKey(workspaceId, realStreamId))?.stream ?? null
}

export function releaseDraftPromotionEvents(workspaceId: string, realStreamId: string): void {
  const promotion = promotionsByRealStreamId.get(workspaceScopedKey(workspaceId, realStreamId))
  if (promotion) delete promotion.events
}

export class DraftPromotionAbortedError extends Error {
  override readonly name = "AbortError"
}

export function waitForDraftPromotion(
  workspaceId: string,
  draftId: string,
  options: { signal?: AbortSignal; timeoutMs?: number } = {}
): Promise<string> {
  const existing = promotionsByDraftId.get(workspaceScopedKey(workspaceId, draftId))
  if (existing) return Promise.resolve(existing.realStreamId)

  return new Promise((resolve, reject) => {
    let unsubscribe = () => {}
    const timeout = setTimeout(() => {
      cleanup()
      reject(new Error("Timed out waiting for draft promotion"))
    }, options.timeoutMs ?? 30_000)
    const abort = () => {
      cleanup()
      reject(new DraftPromotionAbortedError("Draft promotion wait aborted"))
    }
    const cleanup = () => {
      clearTimeout(timeout)
      options.signal?.removeEventListener("abort", abort)
      unsubscribe()
    }

    unsubscribe = onDraftPromoted((promotion) => {
      if (promotion.workspaceId !== workspaceId || promotion.draftId !== draftId) return
      cleanup()
      resolve(promotion.realStreamId)
    })
    if (options.signal?.aborted) abort()
    else options.signal?.addEventListener("abort", abort, { once: true })
  })
}

export function emitDraftPromoted(promotion: DraftPromotion): void {
  promotionsByDraftId.set(workspaceScopedKey(promotion.workspaceId, promotion.draftId), promotion)
  promotionsByRealStreamId.set(workspaceScopedKey(promotion.workspaceId, promotion.realStreamId), promotion)
  for (const listener of listeners) {
    listener(promotion)
  }
}
