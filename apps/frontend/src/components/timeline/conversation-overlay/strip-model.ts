import { isMentionActivityType, type Activity, type ConversationMapDay, type StreamEvent } from "@threahq/types"
import { formatISODate } from "@/lib/dates"
import { isGroupableMessage, itemDayStartMs, type TimelineItem } from "../event-list"
import { rowReadState, type ReadFrontier } from "../read-frontier-context"

export type StripMark = "new" | "mention" | null

export type StripItem =
  | {
      kind: "message"
      messageId: string
      day: string
      conversationId: string | null
      length: number
      mark?: StripMark
    }
  | { kind: "other"; day: string | null }

type ItemTarget = { kind: "item"; index: number }
type DayTarget = { kind: "day"; day: string }

export interface StripShare {
  conversationId: string
  count: number
}

export type StripSegment =
  | { kind: "day"; day: string; target: ItemTarget }
  | { kind: "unread"; day: string; target: ItemTarget }
  | { kind: "heading"; label: string; day: string; target: ItemTarget }
  | { kind: "month"; month: string; target: DayTarget }
  | {
      kind: "tick"
      day: string
      anchorId: string
      conversationId: string | null
      weight: number
      mark: StripMark
      target: ItemTarget
    }
  | { kind: "bar"; day: string; total: number; shares: StripShare[]; target: DayTarget }

export interface StripModel {
  segments: StripSegment[]
  segmentOfItem: Int32Array
  loadedFrom: number
  loadedTo: number
}

export interface StripModelSources {
  items: readonly StripItem[]
  days: readonly ConversationMapDay[]
  listed: { has(conversationId: string): boolean }
}

const TICK_MIN_WEIGHT = 0.3
const TICK_FULL_LENGTH = 280

function tickWeight(length: number): number {
  return Math.min(1, TICK_MIN_WEIGHT + (length / TICK_FULL_LENGTH) * (1 - TICK_MIN_WEIGHT))
}

export function loadedDayRange(items: readonly StripItem[]): { first: string; last: string } | null {
  let first: string | null = null
  let last: string | null = null
  for (const item of items) {
    if (item.kind !== "message") continue
    first ??= item.day
    last = item.day
  }
  return first === null || last === null ? null : { first, last }
}

export function buildStripModel({ items, days, listed }: StripModelSources): StripModel {
  const range = loadedDayRange(items)

  const sharesByDay = new Map<string, StripShare[]>()
  for (const row of days) {
    const shares = sharesByDay.get(row.day)
    if (shares) shares.push({ conversationId: row.conversationId, count: row.count })
    else sharesByDay.set(row.day, [{ conversationId: row.conversationId, count: row.count }])
  }
  const orderedDays = [...sharesByDay.keys()].sort()

  const segments: StripSegment[] = []
  const pushBars = (barDays: readonly string[], previousMonth: string | null) => {
    let month = previousMonth
    for (const day of barDays) {
      if (day.slice(0, 7) !== month) {
        month = day.slice(0, 7)
        segments.push({ kind: "month", month, target: { kind: "day", day } })
      }
      const shares = sharesByDay.get(day) ?? []
      const total = shares.reduce((sum, share) => sum + share.count, 0)
      segments.push({ kind: "bar", day, total, shares, target: { kind: "day", day } })
    }
  }

  const segmentOfItem = new Int32Array(items.length).fill(-1)
  if (range === null) {
    pushBars(orderedDays, null)
    return { segments, segmentOfItem, loadedFrom: segments.length, loadedTo: segments.length }
  }

  const windowFirst = range.first
  const windowLast = range.last
  pushBars(
    orderedDays.filter((day) => day < windowFirst),
    null
  )
  const loadedFrom = segments.length

  let markerDay: string | null = null
  let unreadMarked = false
  let rowDay: string | null = null
  let dayStartIndex = 0
  items.forEach((item, index) => {
    if (item.day !== null && item.day !== rowDay) {
      rowDay = item.day
      dayStartIndex = index
    }
    if (item.kind !== "message") return
    if (item.day !== markerDay) {
      markerDay = item.day
      segments.push({ kind: "day", day: item.day, target: { kind: "item", index: dayStartIndex } })
    }
    const mark = item.mark ?? null
    if (mark !== null && !unreadMarked) {
      unreadMarked = true
      segments.push({ kind: "unread", day: item.day, target: { kind: "item", index } })
    }
    segmentOfItem[index] = segments.length
    segments.push({
      kind: "tick",
      day: item.day,
      anchorId: item.messageId,
      conversationId: item.conversationId !== null && listed.has(item.conversationId) ? item.conversationId : null,
      weight: tickWeight(item.length),
      mark,
      target: { kind: "item", index },
    })
  })
  const loadedTo = segments.length

  fillNonMessageItems(items, segmentOfItem, segments)

  pushBars(
    orderedDays.filter((day) => day > windowLast),
    windowLast.slice(0, 7)
  )
  return { segments, segmentOfItem, loadedFrom, loadedTo }
}

function fillNonMessageItems(items: readonly StripItem[], segmentOfItem: Int32Array, segments: StripSegment[]) {
  let next = -1
  let nextDay: string | null = null
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]
    if (item.kind === "message") {
      next = segmentOfItem[i]
      nextDay = item.day
      continue
    }
    if (next >= 0 && item.day === nextDay) {
      const marker = segments[next - 1]
      segmentOfItem[i] = marker?.kind === "day" && marker.day === nextDay ? next - 1 : next
    }
  }
  let previous = -1
  for (let i = 0; i < items.length; i++) {
    if (segmentOfItem[i] >= 0) {
      previous = segmentOfItem[i]
      continue
    }
    segmentOfItem[i] = previous
  }
  fillLeadingItems(segmentOfItem)
}

function fillLeadingItems(segmentOfItem: Int32Array) {
  const firstMapped = segmentOfItem.find((segment) => segment >= 0) ?? -1
  for (let i = 0; i < segmentOfItem.length && segmentOfItem[i] < 0; i++) segmentOfItem[i] = firstMapped
}

export interface StripMarkSources {
  frontier: ReadFrontier
  viewerId: string | null
  mentionMessageIds: ReadonlySet<string>
}

export function mentionMessageKey(state: { unreadActivities?: readonly Activity[] }, streamId: string): string {
  const ids = new Set<string>()
  for (const activity of state.unreadActivities ?? []) {
    if (activity.streamId === streamId && activity.messageId && isMentionActivityType(activity.activityType)) {
      ids.add(activity.messageId)
    }
  }
  return [...ids].sort().join(",")
}

function stripMarkOf(event: StreamEvent, messageId: string, sources: StripMarkSources): StripMark {
  if (event.actorId === sources.viewerId) return null
  if (rowReadState(event.sequence, messageId, sources.frontier) !== "unread") return null
  return sources.mentionMessageIds.has(messageId) ? "mention" : "new"
}

export function stripItemsFromTimeline(
  items: readonly TimelineItem[],
  marks: StripMarkSources | null = null
): StripItem[] {
  let lastMs: number | null = null
  let lastDay: string | null = null
  const dayOf = (ms: number | null): string | null => {
    if (ms === null) return null
    if (ms !== lastMs) {
      lastMs = ms
      lastDay = formatISODate(new Date(ms))
    }
    return lastDay
  }
  return items.map((item): StripItem => {
    const day = dayOf(itemDayStartMs(item))
    if (item.type !== "event" || day === null || !isGroupableMessage(item.event)) return { kind: "other", day }
    const payload = item.event.payload as { messageId?: string; contentMarkdown?: string } | undefined
    if (!payload?.messageId) return { kind: "other", day }
    return {
      kind: "message",
      messageId: payload.messageId,
      day,
      conversationId: item.conversationRow?.conversationId ?? null,
      length: payload.contentMarkdown?.length ?? 0,
      mark: marks ? stripMarkOf(item.event, payload.messageId, marks) : null,
    }
  })
}

export const STRIP_LABEL_PX = 14
export const STRIP_TICK_PITCH = 3
export const STRIP_BAR_PITCH = 5
const STRIP_MIN_LABEL_GAP = 30
const STRIP_WINDOW_SHARE = 0.55

export type StripRow =
  | { kind: "label"; segment: number; top: number }
  | { kind: "ticks" | "bars"; from: number; to: number; top: number; height: number }

export interface StripLayout {
  height: number
  tops: Float64Array
  heights: Float64Array
  rows: StripRow[]
}

const isMarker = (segment: StripSegment) =>
  segment.kind === "day" || segment.kind === "month" || segment.kind === "unread" || segment.kind === "heading"

function segmentHeight(segment: StripSegment, labelled: boolean, tickPx: number, barPx: number): number {
  if (isMarker(segment)) return labelled ? STRIP_LABEL_PX : 0
  return segment.kind === "tick" ? tickPx : barPx
}

export function layoutStrip(model: StripModel, height: number): StripLayout {
  const { segments } = model
  const count = segments.length
  const tops = new Float64Array(count)
  const heights = new Float64Array(count)
  let ticks = 0
  let bars = 0
  let markers = 0
  for (const segment of segments) {
    if (segment.kind === "tick") ticks++
    else if (segment.kind === "bar") bars++
    else markers++
  }

  const natural = markers * STRIP_LABEL_PX + ticks * STRIP_TICK_PITCH + bars * STRIP_BAR_PITCH
  const labelled = new Uint8Array(count)
  let tickPx = STRIP_TICK_PITCH
  let barPx = STRIP_BAR_PITCH
  if (natural <= height) {
    segments.forEach((segment, i) => (labelled[i] = isMarker(segment) ? 1 : 0))
  } else {
    const provisional = shareContent(height, ticks, bars)
    let y = 0
    let lastLabel = -Infinity
    segments.forEach((segment, i) => {
      if (isMarker(segment)) {
        if (segment.kind === "unread" || y - lastLabel >= STRIP_MIN_LABEL_GAP) {
          labelled[i] = 1
          lastLabel = y
        }
        return
      }
      y += segment.kind === "tick" ? provisional.tickPx : provisional.barPx
    })
    const labelCount = labelled.reduce((sum, value) => sum + value, 0)
    const shared = shareContent(Math.max(0, height - labelCount * STRIP_LABEL_PX), ticks, bars)
    tickPx = shared.tickPx
    barPx = shared.barPx
  }

  let y = 0
  segments.forEach((segment, i) => {
    tops[i] = y
    heights[i] = segmentHeight(segment, labelled[i] === 1, tickPx, barPx)
    y += heights[i]
  })

  const rows: StripRow[] = []
  let open: Extract<StripRow, { kind: "ticks" | "bars" }> | null = null
  segments.forEach((segment, i) => {
    if (isMarker(segment)) {
      open = null
      if (labelled[i]) rows.push({ kind: "label", segment: i, top: tops[i] })
      return
    }
    const kind = segment.kind === "tick" ? "ticks" : "bars"
    const pitch = kind === "ticks" ? STRIP_TICK_PITCH : STRIP_BAR_PITCH
    if (open && open.kind === kind && tops[i] < open.top + pitch - 1e-6) {
      open.to = i + 1
      open.height = tops[i] + heights[i] - open.top
      return
    }
    open = { kind, from: i, to: i + 1, top: tops[i], height: heights[i] }
    rows.push(open)
  })
  return { height, tops, heights, rows }
}

function shareContent(room: number, ticks: number, bars: number): { tickPx: number; barPx: number } {
  const tickNatural = ticks * STRIP_TICK_PITCH
  const barNatural = bars * STRIP_BAR_PITCH
  if (tickNatural + barNatural <= room) return { tickPx: STRIP_TICK_PITCH, barPx: STRIP_BAR_PITCH }
  if (ticks === 0) return { tickPx: 0, barPx: room / bars }
  if (bars === 0) return { tickPx: room / ticks, barPx: 0 }
  const windowPx = Math.min(tickNatural, Math.max(room - barNatural, room * STRIP_WINDOW_SHARE))
  return { tickPx: windowPx / ticks, barPx: (room - windowPx) / bars }
}

export function segmentAt(layout: StripLayout, y: number): number {
  const { tops } = layout
  if (tops.length === 0) return -1
  let low = 0
  let high = tops.length - 1
  while (low < high) {
    const mid = (low + high + 1) >> 1
    if (tops[mid] <= y) low = mid
    else high = mid - 1
  }
  return low
}

export function itemShift(from: StripModel, to: StripModel): number {
  if (from === to) return 0
  const anchor = from.segments.find((segment) => segment.kind === "tick")
  if (anchor?.kind !== "tick") return 0
  const now = to.segments.find((segment) => segment.kind === "tick" && segment.anchorId === anchor.anchorId)
  return now?.kind === "tick" ? now.target.index - anchor.target.index : 0
}

export const STRIP_BAND_MIN_PX = 6

export function bandBox(
  model: StripModel,
  layout: StripLayout,
  range: { first: number; last: number }
): { top: number; height: number } | null {
  const lastIndex = model.segmentOfItem.length - 1
  if (lastIndex < 0) return null
  const firstItem = Math.max(0, Math.min(range.first, lastIndex))
  const from = model.segmentOfItem[firstItem]
  const to = model.segmentOfItem[Math.max(0, Math.min(range.last, lastIndex))]
  if (from < 0 || to < 0) return null
  const upper = Math.min(from, to)
  const marker = model.segments[upper - 1]
  const opensDay = (marker?.kind === "day" || marker?.kind === "heading") && marker.target.index >= firstItem
  const top = layout.tops[opensDay ? upper - 1 : upper]
  const bottom = layout.tops[Math.max(from, to)] + layout.heights[Math.max(from, to)]
  const height = Math.max(STRIP_BAND_MIN_PX, bottom - top)
  return { top: Math.max(0, Math.min(top, layout.height - height)), height }
}

export function strongestMark(segments: readonly StripSegment[], from: number, to: number): StripMark {
  let mark: StripMark = null
  for (let i = from; i < to; i++) {
    const segment = segments[i]
    if (segment.kind !== "tick" || segment.mark === null) continue
    if (segment.mark === "mention") return "mention"
    mark = "new"
  }
  return mark
}

export interface ConversationMarks {
  newCount: number
  mentions: number
}

export function marksByConversation(items: readonly StripItem[]): Map<string, ConversationMarks> {
  const marks = new Map<string, ConversationMarks>()
  for (const item of items) {
    if (item.kind !== "message" || !item.mark || item.conversationId === null) continue
    const current = marks.get(item.conversationId) ?? { newCount: 0, mentions: 0 }
    marks.set(item.conversationId, {
      newCount: current.newCount + 1,
      mentions: current.mentions + (item.mark === "mention" ? 1 : 0),
    })
  }
  return marks
}

export type FeedStripRow =
  | { kind: "heading"; label: string; day: string }
  | { kind: "card"; conversationId: string; day: string }
  | { kind: "other" }

export function buildFeedStripModel(rows: readonly FeedStripRow[]): StripModel {
  const segments: StripSegment[] = []
  const segmentOfItem = new Int32Array(rows.length).fill(-1)
  rows.forEach((row, index) => {
    if (row.kind === "other") {
      segmentOfItem[index] = segments.length - 1
      return
    }
    segmentOfItem[index] = segments.length
    segments.push(
      row.kind === "heading"
        ? { kind: "heading", label: row.label, day: row.day, target: { kind: "item", index } }
        : {
            kind: "tick",
            day: row.day,
            anchorId: row.conversationId,
            conversationId: row.conversationId,
            weight: 1,
            mark: null,
            target: { kind: "item", index },
          }
    )
  })
  fillLeadingItems(segmentOfItem)
  return { segments, segmentOfItem, loadedFrom: 0, loadedTo: segments.length }
}

export function conversationsIn(segments: readonly StripSegment[], from: number, to: number): StripShare[] {
  const counts = new Map<string, number>()
  for (let i = from; i < to; i++) {
    const segment = segments[i]
    if (segment.kind === "tick" && segment.conversationId !== null) {
      counts.set(segment.conversationId, (counts.get(segment.conversationId) ?? 0) + 1)
    } else if (segment.kind === "bar") {
      for (const share of segment.shares) {
        counts.set(share.conversationId, (counts.get(share.conversationId) ?? 0) + share.count)
      }
    }
  }
  return [...counts].map(([conversationId, count]) => ({ conversationId, count }))
}

export function segmentDay(segment: StripSegment): string {
  return segment.kind === "month" ? segment.target.day : segment.day
}

const isDayStop = (segment: StripSegment) =>
  segment.kind === "day" || segment.kind === "bar" || segment.kind === "heading"

export function stepByDay(segments: readonly StripSegment[], from: number, direction: -1 | 1): number {
  let current = -1
  for (let i = Math.min(from, segments.length - 1); i >= 0; i--) {
    if (isDayStop(segments[i])) {
      current = i
      break
    }
  }
  for (let i = current + direction; i >= 0 && i < segments.length; i += direction) {
    if (isDayStop(segments[i])) return i
  }
  return from
}

export function localDayDate(day: string): Date {
  const [year, month, date] = day.split("-").map(Number)
  return new Date(year, month - 1, date)
}
