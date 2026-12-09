import type { CallSurfaceMode } from "@/stores/call-store"

export const DRAWER_MIN_HEIGHT = 44
export const DRAWER_COMPACT_HEIGHT = 80
export const DRAWER_STANDARD_HEIGHT = 248
export const DRAWER_FULL_SNAP_HEIGHT = 420

export const FLICK_VELOCITY = 0.5

const MODES: readonly CallSurfaceMode[] = ["min", "compact", "standard", "full"]
const HEIGHTS: readonly number[] = [
  DRAWER_MIN_HEIGHT,
  DRAWER_COMPACT_HEIGHT,
  DRAWER_STANDARD_HEIGHT,
  DRAWER_FULL_SNAP_HEIGHT,
]

export function nearestStep(value: number, velocity: number, steps: readonly number[]): number {
  let idx = 0
  let best = Infinity
  for (let i = 0; i < steps.length; i++) {
    const d = Math.abs(steps[i] - value)
    if (d < best) {
      best = d
      idx = i
    }
  }

  if (velocity > FLICK_VELOCITY) {
    const nextUp = steps.findIndex((s) => s > value)
    const target = nextUp === -1 ? steps.length - 1 : nextUp
    return Math.max(idx, target)
  }

  if (velocity < -FLICK_VELOCITY) {
    let nextDown = 0
    for (let i = steps.length - 1; i >= 0; i--) {
      if (steps[i] < value) {
        nextDown = i
        break
      }
    }
    return Math.min(idx, nextDown)
  }

  return idx
}

export function nearestMode(heightPx: number, velocityPxPerMs: number): CallSurfaceMode {
  return MODES[nearestStep(heightPx, velocityPxPerMs, HEIGHTS)]
}
