import {
  ContextIntents,
  ContextRefKinds,
  VIEWPORT_MAX_VISIBLE_IDS,
  type ContextBag,
  type ContextRef,
  type ViewportContextRef,
} from "@threahq/types"
import { collectRowRects, pickVisibleRows, readViewportBounds, type VisibleRow } from "@/lib/timeline/visible-rows"

export function pickVisibleMessageIds(
  rows: VisibleRow[],
  bounds: { top: number; bottom: number },
  max: number = VIEWPORT_MAX_VISIBLE_IDS
): string[] {
  const ids = pickVisibleRows(rows, bounds).map((row) => row.id)
  return ids.length > max ? ids.slice(ids.length - max) : ids
}

export function captureViewportMessageIds(scroller: HTMLElement): string[] {
  return pickVisibleMessageIds(collectRowRects(scroller, "messageId"), readViewportBounds(scroller))
}

export function buildViewportRef(scroller: HTMLElement, streamId: string): ViewportContextRef | null {
  const visibleMessageIds = captureViewportMessageIds(scroller)
  if (visibleMessageIds.length === 0) return null
  return {
    kind: ContextRefKinds.VIEWPORT,
    streamId,
    visibleMessageIds,
    capturedAt: new Date().toISOString(),
  }
}

export function buildAsideBag(refs: ContextRef[]): ContextBag {
  return { intent: ContextIntents.ASIDE, refs }
}
