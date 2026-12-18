import type { ConversationMapDay } from "@threahq/types"
import { loadedDayRange, type StripItem } from "./strip-model"

export type ConversationPart =
  | { kind: "loaded"; key: string; day: string; firstIndex: number; lastIndex: number }
  | { kind: "day"; key: string; day: string; side: "older" | "newer" }

type LoadedPart = Extract<ConversationPart, { kind: "loaded" }>

export interface PartViewport {
  top: number
  last: number
}

export function conversationParts(
  items: readonly StripItem[],
  days: readonly ConversationMapDay[],
  conversationId: string
): ConversationPart[] {
  const loaded: LoadedPart[] = []
  const loadedIds = new Set<string>()
  let open: LoadedPart | null = null
  let interruptedBeforeFirst = false
  items.forEach((item, index) => {
    if (item.kind !== "message") return
    loadedIds.add(item.messageId)
    if (item.conversationId === null) return
    if (item.conversationId !== conversationId) {
      if (loaded.length === 0) interruptedBeforeFirst = true
      open = null
      return
    }
    if (open) {
      open.lastIndex = index
      return
    }
    open = { kind: "loaded", key: item.messageId, day: item.day, firstIndex: index, lastIndex: index }
    loaded.push(open)
  })

  const dayPart =
    (side: "older" | "newer") =>
    (row: ConversationMapDay): ConversationPart => ({ kind: "day", key: row.firstMessageId, day: row.day, side })
  const own = days.filter((row) => row.conversationId === conversationId)
  const range = loadedDayRange(items)
  if (range === null) return own.map(dayPart("older"))

  const edge = own.find((row) => row.day === range.first && !loadedIds.has(row.firstMessageId))
  if (edge && !interruptedBeforeFirst && loaded[0]?.day === range.first) loaded.shift()
  return [
    ...own.filter((row) => row.day < range.first).map(dayPart("older")),
    ...(edge ? [dayPart("older")(edge)] : []),
    ...loaded,
    ...own.filter((row) => row.day > range.last).map(dayPart("newer")),
  ]
}

export interface PartAnchor {
  messageId: string
  day: string
  restart: boolean
}

export interface PartSteps {
  position: number
  previous: number | null
  next: number | null
}

function stepsAround(parts: readonly ConversationPart[], position: number, restart: boolean): PartSteps {
  const previous = restart ? position : position - 1
  return {
    position,
    previous: previous >= 0 ? previous : null,
    next: position + 1 < parts.length ? position + 1 : null,
  }
}

function lastPartStartingBy(parts: readonly ConversationPart[], index: number): number {
  let found = -1
  parts.forEach((part, position) => {
    if (part.kind === "loaded" ? part.firstIndex <= index : part.side === "older") found = position
  })
  return found
}

export function rememberedSteps(
  parts: readonly ConversationPart[],
  items: readonly StripItem[],
  anchor: PartAnchor
): PartSteps | null {
  const at = items.findIndex((item) => item.kind === "message" && item.messageId === anchor.messageId)
  const position =
    at >= 0 ? lastPartStartingBy(parts, at) : parts.findIndex((part) => part.kind === "day" && part.day === anchor.day)
  if (position < 0) return null
  return stepsAround(parts, position, anchor.restart || parts[position]!.key !== anchor.messageId)
}

export function screenSteps(parts: readonly ConversationPart[], viewport: PartViewport | null): PartSteps {
  const position = lastPartStartingBy(parts, viewport ? viewport.last : -Infinity)
  const part = parts[position]
  const startsAbove =
    part !== undefined &&
    (part.kind === "day" ? part.side === "older" : viewport !== null && part.firstIndex < viewport.top)
  return stepsAround(parts, position, startsAbove)
}

export function anchorOf(parts: readonly ConversationPart[], steps: PartSteps): PartAnchor | null {
  const part = parts[steps.position]
  return part ? { messageId: part.key, day: part.day, restart: steps.previous === steps.position } : null
}
