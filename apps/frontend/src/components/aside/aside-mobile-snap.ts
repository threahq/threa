import { nearestStep } from "@/components/call/mobile-call-drawer-snap"
import type { AsideSheetDetent } from "@/stores/aside-store"

export type AsideDetent = AsideSheetDetent | "closed"
export const ASIDE_DISMISS_HEIGHT = 44
export const ASIDE_PEEK_FRACTION = 0.45

const MOBILE_DETENTS: readonly AsideDetent[] = ["closed", "peek", "full"]

export function steppedAsideDetent(detent: AsideDetent, direction: 1 | -1): AsideDetent {
  const index = MOBILE_DETENTS.indexOf(detent)
  if (index < 0) return detent
  return MOBILE_DETENTS[Math.min(Math.max(index + direction, 0), MOBILE_DETENTS.length - 1)]
}

export function asideMobileSteps(viewportHeight: number): number[] {
  return [ASIDE_DISMISS_HEIGHT, Math.round(viewportHeight * ASIDE_PEEK_FRACTION), viewportHeight]
}

export function asideMobileHeight(detent: AsideDetent, viewportHeight: number): number {
  return asideMobileSteps(viewportHeight)[MOBILE_DETENTS.indexOf(detent)] ?? ASIDE_DISMISS_HEIGHT
}

export function nearestAsideDetent(heightPx: number, velocityPxPerMs: number, viewportHeight: number): AsideDetent {
  return MOBILE_DETENTS[nearestStep(heightPx, velocityPxPerMs, asideMobileSteps(viewportHeight))]
}
