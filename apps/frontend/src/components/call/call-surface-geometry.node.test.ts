import { describe, it, expect } from "vitest"
import {
  anchorSurfaceAtPointer,
  clampSquareToViewport,
  resolveAvoidanceOffset,
  type FloatingSurfaceGeometry,
  type Rect,
} from "./call-surface-geometry"

const VIEWPORT = { width: 1024, height: 768 }

// The ring stack as the browser lays it out: 320px wide, anchored 16px from the
// bottom-right corner. One card is 72px tall, each extra card adds 80px.
function ringStack(cards = 1, viewport = VIEWPORT): Rect {
  const height = cards * 72 + (cards - 1) * 8
  return { x: viewport.width - 16 - 320, y: viewport.height - 16 - height, width: 320, height }
}

// The floating square's interactive groups where its CSS puts them, so the unit
// tests score the same shapes FloatingCallSquare measures at runtime: the whole
// header band (grip, title and action pair are one drag surface), and (connected)
// the centred controls row at the bottom or (joining) the PreJoinGate action block
// centred in the body.
const HEADER_HEIGHT = 45

function headerBand(rect: Rect): Rect {
  return { x: rect.x, y: rect.y, width: rect.width, height: HEADER_HEIGHT }
}

function connectedSquare(rect: Rect): FloatingSurfaceGeometry {
  return {
    rect,
    protectedRects: [headerBand(rect), { x: rect.x + 47, y: rect.y + rect.height - 44, width: 246, height: 36 }],
  }
}

function bare(rect: Rect): FloatingSurfaceGeometry {
  return { rect, protectedRects: [] }
}

function shifted(rect: Rect, offset: { x: number; y: number }): Rect {
  return { ...rect, x: rect.x + offset.x, y: rect.y + offset.y }
}

function overlaps(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height
}

function onScreen(rect: Rect, viewport = VIEWPORT, margin = 8): boolean {
  return (
    rect.x >= margin &&
    rect.y >= margin &&
    rect.x + rect.width <= viewport.width - margin &&
    rect.y + rect.height <= viewport.height - margin
  )
}

describe("clampSquareToViewport", () => {
  const size = { width: 200, height: 200 }
  const viewport = { width: 1000, height: 800 }

  it("clamps past each edge back to the on-screen bound", () => {
    expect(clampSquareToViewport({ x: -50, y: -50 }, size, viewport)).toEqual({ x: 8, y: 8 })
    expect(clampSquareToViewport({ x: 5000, y: 5000 }, size, viewport)).toEqual({ x: 792, y: 592 })
  })

  it("clamps to the margin (never negative) when the square is larger than the viewport", () => {
    const big = { width: 2000, height: 2000 }
    expect(clampSquareToViewport({ x: 400, y: 400 }, big, viewport)).toEqual({ x: 8, y: 8 })
    expect(clampSquareToViewport({ x: -400, y: -400 }, big, viewport)).toEqual({ x: 8, y: 8 })
  })
})

describe("anchorSurfaceAtPointer", () => {
  it("centers and clamps a surface at the pointer", () => {
    const size = { width: 200, height: 48 }
    const viewport = { width: 1000, height: 800 }
    expect(anchorSurfaceAtPointer({ x: 500, y: 400 }, size, viewport)).toEqual({ x: 400, y: 376 })
    expect(anchorSurfaceAtPointer({ x: 500, y: 400 }, size, viewport, { x: 180, y: 24 })).toEqual({
      x: 320,
      y: 376,
    })
    expect(anchorSurfaceAtPointer({ x: 10, y: 10 }, size, viewport)).toEqual({ x: 8, y: 8 })
  })
})

describe("resolveAvoidanceOffset", () => {
  it("stays put with no obstacle, no overlap, or a degenerate rect", () => {
    const ring = ringStack()
    expect(resolveAvoidanceOffset(ring, null, VIEWPORT)).toEqual({ x: 0, y: 0 })
    // Clear of the ring by more than the gap.
    expect(resolveAvoidanceOffset(ring, connectedSquare({ x: 40, y: 40, width: 340, height: 320 }), VIEWPORT)).toEqual({
      x: 0,
      y: 0,
    })
    expect(
      resolveAvoidanceOffset(
        { ...ring, width: 0, height: 0 },
        connectedSquare({ x: 676, y: 440, width: 340, height: 320 }),
        VIEWPORT
      )
    ).toEqual({ x: 0, y: 0 })
    expect(resolveAvoidanceOffset(ring, bare({ x: 676, y: 440, width: 0, height: 0 }), VIEWPORT)).toEqual({
      x: 0,
      y: 0,
    })
  })

  it("lifts the ring above a bottom-right expanded square", () => {
    const square = connectedSquare({ x: 676, y: 440, width: 340, height: 320 })
    const ring = ringStack()
    const offset = resolveAvoidanceOffset(ring, square, VIEWPORT)
    expect(offset).toEqual({ x: 0, y: -324 })
    expect(overlaps(shifted(ring, offset), square.rect)).toBe(false)
    expect(onScreen(shifted(ring, offset))).toBe(true)
  })

  it("escapes sideways when a tall square leaves no headroom", () => {
    const tall = connectedSquare({ x: 676, y: 8, width: 340, height: 740 })
    const ring = ringStack()
    const offset = resolveAvoidanceOffset(ring, tall, VIEWPORT)
    expect(offset).toEqual({ x: -344, y: 0 })
    expect(overlaps(shifted(ring, offset), tall.rect)).toBe(false)
    expect(onScreen(shifted(ring, offset))).toBe(true)
  })

  it("clears a multi-card stack as one block", () => {
    const square = connectedSquare({ x: 676, y: 440, width: 340, height: 320 })
    const stack = ringStack(3)
    const offset = resolveAvoidanceOffset(stack, square, VIEWPORT)
    expect(overlaps(shifted(stack, offset), square.rect)).toBe(false)
    expect(onScreen(shifted(stack, offset))).toBe(true)
  })

  it("keeps every measured control group clear when nothing fits, over minimizing total overlap", () => {
    // Reachable desktop layout: 640x500 viewport, expanded square parked in its
    // clamped bottom-right home, three stacked ring cards. Every escape direction
    // runs off-screen, so the fallback ranks clamped placements.
    const viewport = { width: 640, height: 500 }
    const square = connectedSquare({ x: 292, y: 172, width: 340, height: 320 })
    const stack = ringStack(3, viewport)
    expect(stack).toEqual({ x: 304, y: 252, width: 320, height: 232 })

    // Clamped "left" (-296, 0) is the only placement that clears both groups:
    // clamped "above" carries less total overlap but rides onto the header band,
    // and staying put lies across the controls row.
    const offset = resolveAvoidanceOffset(stack, square, viewport)
    expect(offset).toEqual({ x: -296, y: 0 })

    const placed = shifted(stack, offset)
    for (const region of square.protectedRects) expect(overlaps(placed, region)).toBe(false)
    expect(onScreen(placed, viewport)).toBe(true)
  })

  it("stays on-screen with the least residual overlap when nothing fits", () => {
    const viewport = { width: 400, height: 400 }
    // No protected groups, so the second-tier total-overlap ranking decides.
    const square = bare({ x: 40, y: 40, width: 320, height: 320 })
    const ring = { x: 60, y: 300, width: 320, height: 72 }
    const offset = resolveAvoidanceOffset(ring, square, viewport)
    expect(offset).toEqual({ x: 0, y: -292 })
    expect(onScreen(shifted(ring, offset), viewport)).toBe(true)
  })
})
