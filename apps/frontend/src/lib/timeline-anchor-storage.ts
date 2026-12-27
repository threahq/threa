import { createPlaceStore } from "@/lib/place-storage"

export interface TimelineAnchor {
  targetId: string
  offsetPx: number
}

const anchors = createPlaceStore<TimelineAnchor>({
  suffix: "timeline-anchors",
  ttlMs: 12 * 60 * 60 * 1000,
  parse: ({ targetId, offsetPx }) =>
    typeof targetId === "string" && Number.isFinite(offsetPx) ? { targetId, offsetPx: offsetPx as number } : null,
})

export const saveTimelineAnchor = anchors.save
export const loadTimelineAnchor = anchors.load
export const clearTimelineAnchor = anchors.clear
