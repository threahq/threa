export interface Point {
  x: number
  y: number
}

export interface Size {
  width: number
  height: number
}

export interface Rect extends Point, Size {}

export const CALL_SURFACE_PROTECTED_ATTR = "data-call-surface-protected"

export interface FloatingSurfaceGeometry {
  rect: Rect
  protectedRects: Rect[]
}

const NO_OFFSET: Point = { x: 0, y: 0 }

export function clampSquareToViewport(pos: Point, size: Size, viewport: Size, margin = 8): Point {
  const maxX = Math.max(margin, viewport.width - size.width - margin)
  const maxY = Math.max(margin, viewport.height - size.height - margin)
  return {
    x: Math.min(Math.max(pos.x, margin), maxX),
    y: Math.min(Math.max(pos.y, margin), maxY),
  }
}

export function anchorSurfaceAtPointer(
  pointer: Point,
  size: Size,
  viewport: Size,
  anchor: Point = { x: size.width / 2, y: size.height / 2 },
  margin = 8
): Point {
  return clampSquareToViewport({ x: pointer.x - anchor.x, y: pointer.y - anchor.y }, size, viewport, margin)
}

function inflate(rect: Rect, by: number): Rect {
  return { x: rect.x - by, y: rect.y - by, width: rect.width + by * 2, height: rect.height + by * 2 }
}

function shift(rect: Rect, offset: Point): Rect {
  return { ...rect, x: rect.x + offset.x, y: rect.y + offset.y }
}

function overlapArea(a: Rect, b: Rect): number {
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)
  const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y)
  return w > 0 && h > 0 ? w * h : 0
}

function fitsViewport(rect: Rect, viewport: Size, margin: number): boolean {
  return (
    rect.x >= margin &&
    rect.y >= margin &&
    rect.x + rect.width <= viewport.width - margin &&
    rect.y + rect.height <= viewport.height - margin
  )
}

export function resolveAvoidanceOffset(
  surface: Rect,
  obstacle: FloatingSurfaceGeometry | null,
  viewport: Size,
  gap = 12,
  margin = 8
): Point {
  if (!obstacle) return NO_OFFSET
  const { rect, protectedRects } = obstacle
  if (surface.width <= 0 || surface.height <= 0 || rect.width <= 0 || rect.height <= 0) return NO_OFFSET

  const blocked = inflate(rect, gap)
  if (overlapArea(surface, blocked) === 0) return NO_OFFSET

  const escapes = (box: Rect): Point[] => [
    { x: 0, y: box.y - (surface.y + surface.height) },
    { x: box.x - (surface.x + surface.width), y: 0 },
    { x: 0, y: box.y + box.height - surface.y },
    { x: box.x + box.width - surface.x, y: 0 },
  ]

  const wholeEscapes = escapes(blocked)
  for (const candidate of wholeEscapes) {
    if (fitsViewport(shift(surface, candidate), viewport, margin)) return candidate
  }

  const axisEscapes: Point[] = [...wholeEscapes, ...protectedRects.flatMap((region) => escapes(inflate(region, gap)))]

  const score = (candidate: Point) => {
    const pos = clampSquareToViewport(shift(surface, candidate), surface, viewport, margin)
    const placed = { ...surface, ...pos }
    return {
      offset: { x: pos.x - surface.x, y: pos.y - surface.y },
      protectedArea: protectedRects.reduce((sum, region) => sum + overlapArea(placed, region), 0),
      totalArea: overlapArea(placed, blocked),
    }
  }

  let best = score(NO_OFFSET)
  const rank = (candidates: Point[]) => {
    for (const candidate of candidates) {
      const next = score(candidate)
      if (
        next.protectedArea < best.protectedArea ||
        (next.protectedArea === best.protectedArea && next.totalArea < best.totalArea)
      ) {
        best = next
      }
    }
  }

  rank(axisEscapes)
  if (best.protectedArea > 0) {
    rank(axisEscapes.flatMap((horizontal) => axisEscapes.map((vertical) => ({ x: horizontal.x, y: vertical.y }))))
  }
  return best.offset
}

export function placementOverlapsProtected(
  surface: Rect,
  offset: Point,
  obstacle: FloatingSurfaceGeometry | null
): boolean {
  if (!obstacle) return false
  const placed = shift(surface, offset)
  return obstacle.protectedRects.some((region) => overlapArea(placed, region) > 0)
}
