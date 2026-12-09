export interface Box {
  top: number
  bottom: number
  left: number
  right: number
}

export interface Size {
  width: number
  height: number
}

export interface Placement {
  top: number
  left: number
}

export interface PlacementInput {
  last: Box
  union: Box
  size: Size
  bounds: Box
}

export const HANDLE_CLEARANCE_PX = 34

export const RESERVED_BOTTOM_PX = 96

const EDGE_PX = 12

export const DRAG_THRESHOLD_PX = 8

export const REATTACH_SNAP_PX = 48

function clampLeft(left: number, size: Size, bounds: Box): number {
  const lo = bounds.left + EDGE_PX
  const hi = bounds.right - EDGE_PX - size.width
  return Math.max(lo, Math.min(left, hi))
}

export function clampToBounds(point: { top: number; left: number }, size: Size, bounds: Box): Placement {
  return {
    top: Math.max(bounds.top, Math.min(point.top, bounds.bottom - size.height)),
    left: clampLeft(point.left, size, bounds),
  }
}

export function isSelectionVisible(union: Box, scroller: Box): boolean {
  return union.bottom > scroller.top && union.top < scroller.bottom
}

export function placeSelectionPill(input: PlacementInput): Placement {
  const { last, union, size, bounds } = input
  const left = clampLeft(union.left + (union.right - union.left) / 2 - size.width / 2, size, bounds)

  const below = last.bottom + HANDLE_CLEARANCE_PX
  if (below >= bounds.top && below + size.height <= bounds.bottom) return { top: below, left }

  return { top: bounds.bottom - size.height, left }
}
