import { memo, useMemo } from "react"
import {
  ConversationStatuses,
  type StreamEvent,
  type AsideAnchoredEventPayload,
  type DelegationStatusChangedEventPayload,
  type SubagentStatusChangedEventPayload,
  type BotAccessStatusChangedEventPayload,
  type DecisionResolvedEventPayload,
  type CallEndedEventPayload,
  type DocActivityEventPayload,
} from "@threahq/types"
import { getSessionId, getSessionSlotKey, getTriggerMessageId } from "./session-grouping"
import { getCommandId, isOwnCommandEvent } from "./command-grouping"
import type { SubagentThreadRun } from "@/lib/subagent-display"
import { useSocket, useCoordinatedLoading } from "@/contexts"
import { useStopAgentSession, useIsNewMessage, type NewMessageFlash } from "@/hooks"
import { LoaderCircle } from "@/components/icons"
import { EventItem } from "./event-item"
import type { RunFold, RunFoldStore } from "./run-fold"
import { RunFoldProvider } from "./run-fold-context"
import { AsideAnchorEvent } from "./aside-anchor-event"
import { AgentSessionEvent } from "./agent-session-event"
import { AgentRunGroupEvent } from "./agent-run-group-event"
import { deriveSessionStatus, isLiveSessionStatus } from "./agent-session-status"
import { isPastFrontier } from "@/lib/read-frontier"
import { CommandEvent } from "./command-event"
import { DocActivityEvent } from "./doc-activity-event"
import { UnreadDivider } from "./unread-divider"
import { DayDivider } from "./day-divider"
import { localStartOfDayMs } from "@/lib/dates"
import { isSameAuthorRun } from "@/lib/message-grouping"
import { MessageRowSkeleton } from "@/components/message/message-row-skeleton"
import { TimelineSkeletonRows } from "./timeline-skeleton"
import { ConversationOverlayRow } from "./conversation-overlay/conversation-overlay"
import type {
  ConversationOverlayContext,
  ConversationOverlayModel,
  ConversationRevival,
  ConversationRowAnnotation,
} from "./conversation-overlay/model"
import type { ConversationWithStaleness } from "@threahq/types"

interface EventListProps {
  timelineItems: TimelineItem[]
  isLoading: boolean
  isConfirmedEmpty?: boolean
  workspaceId: string
  streamId: string
  highlightMessageId?: string | null
  firstUnreadEventId?: string
  isDividerDimmed?: boolean
  hideSessionCards?: boolean
  subagentThreadRun?: SubagentThreadRun | null
  newMessageFlash?: NewMessageFlash
  viewerIsMember?: boolean
  batch?: BatchTimelineState
  conversationOverlay?: ConversationOverlayContext
}

export interface BatchTimelineState {
  enabled: boolean
  dragSelect: boolean
  selectedMessageIds: Set<string>
  invalidTargetIds: Set<string>
  hoveredTargetId: string | null
  onToggleMessage: (messageId: string) => void
}

export type TimelineItem =
  | {
      type: "event"
      event: StreamEvent
      groupContinuation?: boolean
      conversationBoundary?: boolean
      conversationRow?: ConversationRowAnnotation
      revival?: ConversationRevival
      runFold?: RunFold
      asideAnchors?: StreamEvent[]
    }
  | { type: "command_group"; commandId: string; events: StreamEvent[]; asideAnchors?: StreamEvent[] }
  | { type: "doc_activity_group"; docId: string; events: StreamEvent[]; asideAnchors?: StreamEvent[] }
  | {
      type: "session_group"
      sessionId: string
      sessionVersion: number
      events: StreamEvent[]
      asideAnchors?: StreamEvent[]
    }
  | {
      type: "agent_run_group"
      sessions: SessionGroupItem[]
      events: StreamEvent[]
      unreadCount: number
      asideAnchors?: StreamEvent[]
    }
  | { type: "gap"; afterEventId: string; missingCount: number }
  | { type: "skeleton"; index: number }
  | { type: "day_divider"; dayStartMs: number }

const MESSAGE_EVENT_TYPES = new Set<StreamEvent["eventType"]>(["message_created", "companion_response"])

export function isGroupableMessage(event: StreamEvent): boolean {
  if (!MESSAGE_EVENT_TYPES.has(event.eventType)) return false
  const payload = event.payload as { deletedAt?: string } | undefined
  return !payload?.deletedAt
}

export function annotateAuthorGroups(items: TimelineItem[]): TimelineItem[] {
  let previousMessage: { event: StreamEvent; timeMs: number } | null = null
  return items.map((item) => {
    if (item.type === "event" && item.event.eventType === "aside:anchored") return item
    if (item.type !== "event" || !isGroupableMessage(item.event)) {
      previousMessage = null
      return item
    }
    const currentTimeMs = new Date(item.event.createdAt).getTime()
    const belongsToRun =
      previousMessage != null &&
      isSameAuthorRun(
        {
          authorId: previousMessage.event.actorId,
          authorType: previousMessage.event.actorType,
          createdAtMs: previousMessage.timeMs,
        },
        { authorId: item.event.actorId, authorType: item.event.actorType, createdAtMs: currentTimeMs }
      )

    previousMessage = { event: item.event, timeMs: currentTimeMs }

    if (!belongsToRun) return item
    return { ...item, groupContinuation: true }
  })
}

export function annotateConversationRows(items: TimelineItem[], model: ConversationOverlayModel): TimelineItem[] {
  let previousConversationId: string | null = null
  return items.map((item) => {
    if (item.type !== "event" || !isGroupableMessage(item.event)) return item
    const messageId = (item.event.payload as { messageId?: string })?.messageId
    if (!messageId) return item
    const conversationId = model.conversationIdByMessageId.get(messageId) ?? null
    const blockStart = conversationId != null && conversationId !== previousConversationId
    previousConversationId = conversationId
    return { ...item, conversationRow: { conversationId, blockStart } }
  })
}

export function annotateConversationRevivals(
  items: TimelineItem[],
  membership: ReadonlyMap<string, string>,
  conversationsById: ReadonlyMap<string, ConversationWithStaleness>,
  settlingMessageIds: ReadonlySet<string>
): TimelineItem[] {
  const seen = new Set<string>()
  const lastActivityByConversation = new Map<string, string>()
  let previousConversationId: string | null = null
  let runConversationId: string | null = null
  return items.map((item) => {
    if (item.type !== "event" || !isGroupableMessage(item.event)) return item
    const payload = item.event.payload as { messageId?: string; declaredConversationId?: string }
    const messageId = payload?.messageId
    if (!messageId) return item
    const declared = payload.declaredConversationId
    const declaredRow = declared != null ? conversationsById.get(declared) : undefined
    const declaredRetired = declaredRow?.status === ConversationStatuses.RESOLVED && declaredRow.messageIds.length === 0
    const isDeclared = !declaredRetired && declared != null
    const conversationId = settlingMessageIds.has(messageId)
      ? null
      : ((declaredRetired ? undefined : declared) ?? membership.get(messageId) ?? null)
    let revival: ConversationRevival | undefined
    if (conversationId != null) {
      const blockStart = conversationId !== previousConversationId
      if (blockStart && (isDeclared || seen.has(conversationId))) {
        revival = {
          conversationId,
          streamId: conversationsById.get(conversationId)?.streamId ?? "",
          topicSummary: conversationsById.get(conversationId)?.topicSummary ?? null,
          previousActivityAt: lastActivityByConversation.get(conversationId),
        }
      }
      seen.add(conversationId)
      lastActivityByConversation.set(conversationId, item.event.createdAt)
      previousConversationId = conversationId
    }
    const conversationBoundary =
      conversationId != null && runConversationId != null && conversationId !== runConversationId
    const splits = item.groupContinuation === true && (revival != null || conversationBoundary)
    runConversationId = !item.groupContinuation || splits ? conversationId : (runConversationId ?? conversationId)
    if (splits) return { ...item, revival, groupContinuation: false, conversationBoundary }
    return revival ? { ...item, revival } : item
  })
}

type SessionGroupItem = Extract<TimelineItem, { type: "session_group" }>

type EventGroupItem = Extract<
  TimelineItem,
  { type: "command_group" | "session_group" | "doc_activity_group" | "agent_run_group" }
>

function isEventGroup(item: TimelineItem): item is EventGroupItem {
  return (
    item.type === "command_group" ||
    item.type === "session_group" ||
    item.type === "doc_activity_group" ||
    item.type === "agent_run_group"
  )
}

function groupAnchorIds(item: EventGroupItem): string[] {
  if (item.type === "agent_run_group") return item.sessions.flatMap(groupAnchorIds)
  const ids = item.events.map((event) => event.id)
  return item.type === "doc_activity_group" ? ids : ids.slice(0, 1)
}

function lastRenderedIndex(items: TimelineItem[]): number {
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]!
    if (item.type !== "event" || !ZERO_HEIGHT_EVENT_TYPES.has(item.event.eventType)) return i
  }
  return -1
}

export function mergeDocActivityRuns(items: TimelineItem[]): TimelineItem[] {
  const result: TimelineItem[] = []
  for (const item of items) {
    if (item.type !== "event" || item.event.eventType !== "doc:activity") {
      result.push(item)
      continue
    }
    const docId = (item.event.payload as DocActivityEventPayload).docId
    const last = result[lastRenderedIndex(result)]
    if (last?.type === "doc_activity_group" && last.docId === docId) last.events.push(item.event)
    else result.push({ type: "doc_activity_group", docId, events: [item.event] })
  }
  return result
}

function isTerminalSession(item: TimelineItem | undefined): item is SessionGroupItem {
  return item?.type === "session_group" && !isLiveSessionStatus(deriveSessionStatus(item.events).status)
}

export function mergeAgentRunGroups(
  items: TimelineItem[],
  { frontierSequence }: { frontierSequence: bigint | null | undefined }
): TimelineItem[] {
  const unreadCount = (sessions: SessionGroupItem[]) =>
    sessions.filter((session) => {
      const first = session.events[0]
      return first !== undefined && isPastFrontier(BigInt(first.sequence), frontierSequence)
    }).length

  const result: TimelineItem[] = []
  for (const item of items) {
    const lastIndex = lastRenderedIndex(result)
    const last = result[lastIndex]
    const mergeable =
      isTerminalSession(item) &&
      (isTerminalSession(last) || last?.type === "agent_run_group") &&
      !last.asideAnchors &&
      itemDayStartMs(last) === itemDayStartMs(item)
    if (!mergeable) {
      result.push(item)
      continue
    }
    const sessions = last.type === "agent_run_group" ? [...last.sessions, item] : [last, item]
    result[lastIndex] = {
      type: "agent_run_group",
      sessions,
      events: sessions.flatMap((session) => session.events),
      unreadCount: unreadCount(sessions),
      ...(item.asideAnchors && { asideAnchors: item.asideAnchors }),
    }
  }
  return result
}

const ZERO_HEIGHT_EVENT_TYPES = new Set([
  "reaction_added",
  "reaction_removed",
  "command_dispatched",
  "command_progress",
  "command_completed",
  "command_failed",
  "agent_session:started",
  "agent_session:completed",
  "agent_session:failed",
  "agent_session:interrupted",
  "agent_session:deleted",
  "agent:follow_up_cancelled",
  "delegation:status_changed",
  "subagent:status_changed",
  "bot_access:status_changed",
  "decision:resolved",
  "call_ended",
  "doc:edited",
])

export function collectDividerAnchorIds(items: TimelineItem[]): Set<string> {
  const ids = new Set<string>()
  for (const item of items) {
    if (item.type === "event") {
      if (ZERO_HEIGHT_EVENT_TYPES.has(item.event.eventType)) continue
      ids.add(item.event.id)
    } else if (isEventGroup(item)) {
      for (const id of groupAnchorIds(item)) ids.add(id)
    }
  }
  return ids
}

export function filterVisibleItems(items: TimelineItem[], hideSessionCards?: boolean): RenderedTimelineRows {
  return asRenderedTimelineRows(
    items.filter((item) => {
      if ((item.type === "session_group" || item.type === "agent_run_group") && hideSessionCards) return false
      if (item.type === "event" && ZERO_HEIGHT_EVENT_TYPES.has(item.event.eventType)) return false
      return true
    })
  )
}

declare const renderedRowsBrand: unique symbol
export type RenderedTimelineRows = TimelineItem[] & { readonly [renderedRowsBrand]: true }
type WindowTimelineItems = readonly TimelineItem[] & { readonly [renderedRowsBrand]?: never }

export function asRenderedTimelineRows(items: TimelineItem[]): RenderedTimelineRows {
  return items as RenderedTimelineRows
}

export function findFirstMessageId(items: TimelineItem[]): string | undefined {
  for (const item of items) {
    if (item.type !== "event") continue
    if (item.event.eventType !== "message_created") continue
    const messageId = (item.event.payload as { messageId?: string })?.messageId
    if (messageId) return messageId
  }
  return undefined
}

export function collectCancelledFollowUpIds(items: WindowTimelineItems): Set<string> {
  const ids = new Set<string>()
  for (const item of items) {
    if (item.type !== "event" || item.event.eventType !== "agent:follow_up_cancelled") continue
    const followUpId = (item.event.payload as { followUpId?: string })?.followUpId
    if (followUpId) ids.add(followUpId)
  }
  return ids
}

export function collectDelegationStatusPatches(
  items: WindowTimelineItems
): Map<string, DelegationStatusChangedEventPayload> {
  const patches = new Map<string, DelegationStatusChangedEventPayload>()
  for (const item of items) {
    if (item.type !== "event" || item.event.eventType !== "delegation:status_changed") continue
    const payload = item.event.payload as DelegationStatusChangedEventPayload | undefined
    if (payload?.delegationId) patches.set(payload.delegationId, payload)
  }
  return patches
}

export function collectSubagentStatusPatches(items: WindowTimelineItems): Map<string, StreamEvent> {
  const patches = new Map<string, StreamEvent>()
  for (const item of items) {
    if (item.type !== "event" || item.event.eventType !== "subagent:status_changed") continue
    const payload = item.event.payload as SubagentStatusChangedEventPayload | undefined
    if (payload?.subagentId) patches.set(payload.subagentId, item.event)
  }
  return patches
}

export function collectBotAccessStatusPatches(
  items: WindowTimelineItems
): Map<string, BotAccessStatusChangedEventPayload> {
  const patches = new Map<string, BotAccessStatusChangedEventPayload>()
  for (const item of items) {
    if (item.type !== "event" || item.event.eventType !== "bot_access:status_changed") continue
    const payload = item.event.payload as BotAccessStatusChangedEventPayload | undefined
    if (payload?.requestId) patches.set(payload.requestId, payload)
  }
  return patches
}

export function collectDecisionStatusPatches(items: WindowTimelineItems): Map<string, DecisionResolvedEventPayload> {
  const patches = new Map<string, DecisionResolvedEventPayload>()
  for (const item of items) {
    if (item.type !== "event" || item.event.eventType !== "decision:resolved") continue
    const payload = item.event.payload as DecisionResolvedEventPayload | undefined
    if (!payload?.decisionId) continue
    const existing = patches.get(payload.decisionId)
    if (existing && existing.version > payload.version) continue
    patches.set(payload.decisionId, payload)
  }
  return patches
}

export function collectCallEndedPatches(items: WindowTimelineItems): Map<string, CallEndedEventPayload> {
  const patches = new Map<string, CallEndedEventPayload>()
  for (const item of items) {
    if (item.type !== "event" || item.event.eventType !== "call_ended") continue
    const payload = item.event.payload as CallEndedEventPayload | undefined
    if (payload?.callId) patches.set(payload.callId, payload)
  }
  return patches
}

export function findMessageItemIndex(items: TimelineItem[], messageId: string): number {
  return items.findIndex(
    (item) =>
      item.type === "event" &&
      ((item.event.payload as { messageId?: string })?.messageId === messageId || item.event.id === messageId)
  )
}

export function findEventItemIndex(items: TimelineItem[], eventId: string): number {
  return items.findIndex((item) => {
    if (item.type === "event") return item.event.id === eventId
    if (isEventGroup(item)) return groupAnchorIds(item).includes(eventId)
    return false
  })
}

export function findTimelineTargetIndex(items: TimelineItem[], targetId: string): number {
  const idx = findMessageItemIndex(items, targetId)
  return idx >= 0 ? idx : findEventItemIndex(items, targetId)
}

export function getTimelineItemKey(item: TimelineItem): string {
  switch (item.type) {
    case "command_group":
      return item.commandId
    case "session_group":
      return item.sessionId
    case "agent_run_group":
      return item.sessions[0]!.sessionId
    case "doc_activity_group":
      return `doc_activity:${item.events[0]?.id}`
    case "gap":
      return `gap:${item.afterEventId}`
    case "skeleton":
      return `skeleton:older:${item.index}`
    case "day_divider":
      return `day:${item.dayStartMs}`
    default: {
      const clientMessageId = (item.event.payload as { clientMessageId?: unknown } | undefined)?.clientMessageId
      return typeof clientMessageId === "string" ? clientMessageId : item.event.id
    }
  }
}

export const OLDER_SKELETON_COUNT = 4

export const OLDER_SKELETON_ITEMS: readonly TimelineItem[] = Array.from(
  { length: OLDER_SKELETON_COUNT },
  (_, index) => ({ type: "skeleton" as const, index })
)

function itemContainsEvent(item: TimelineItem, eventId: string): boolean {
  switch (item.type) {
    case "command_group":
    case "session_group":
    case "doc_activity_group":
    case "agent_run_group":
      return item.events.some((event) => event.id === eventId)
    case "gap":
    case "skeleton":
    case "day_divider":
      return false
    default:
      return item.event.id === eventId
  }
}

export function injectGapItems(
  items: TimelineItem[],
  holes: Array<{ afterEventId: string; missingCount: number }>
): TimelineItem[] {
  if (holes.length === 0) return items
  const result: TimelineItem[] = []
  const holesByAnchor = new Map(holes.map((hole) => [hole.afterEventId, hole]))
  for (const item of items) {
    result.push(item)
    for (const [anchorId, hole] of holesByAnchor) {
      if (itemContainsEvent(item, anchorId)) {
        result.push({ type: "gap", afterEventId: hole.afterEventId, missingCount: hole.missingCount })
        holesByAnchor.delete(anchorId)
      }
    }
  }
  return result
}

export function itemDayStartMs(item: TimelineItem): number | null {
  switch (item.type) {
    case "event":
      if (item.event.eventType === "aside:anchored") return null
      return localStartOfDayMs(new Date(item.event.createdAt))
    case "command_group":
    case "session_group":
    case "doc_activity_group":
    case "agent_run_group": {
      const first = item.events[0]
      return first ? localStartOfDayMs(new Date(first.createdAt)) : null
    }
    case "day_divider":
      return item.dayStartMs
    default:
      return null
  }
}

export function injectDayDividers(items: TimelineItem[]): TimelineItem[] {
  const result: TimelineItem[] = []
  let currentDayMs: number | null = null
  for (const item of items) {
    const dayMs = itemDayStartMs(item)
    if (dayMs !== null) {
      if (currentDayMs !== null && dayMs !== currentDayMs) {
        result.push({ type: "day_divider", dayStartMs: dayMs })
      }
      currentDayMs = dayMs
    }
    result.push(item)
  }
  return result
}

export function groupTimelineItems(events: StreamEvent[], currentUserId: string | undefined): TimelineItem[] {
  const result: TimelineItem[] = []
  const commandGroups = new Map<string, StreamEvent[]>()
  const commandPositions = new Map<string, number>()
  const sessionSlots = new Map<string, { sessionId: string; sessionVersion: number; events: StreamEvent[] }>()
  const sessionSlotPositions = new Map<string, number>()
  const triggerBySessionId = new Map<string, string>()
  const sessionVersionById = new Map<string, number>()
  const nextVersionBySlot = new Map<string, number>()

  for (const event of events) {
    if (event.eventType !== "agent_session:started") continue
    const sessionId = getSessionId(event)
    const triggerMessageId = getTriggerMessageId(event)
    if (sessionId && triggerMessageId) {
      triggerBySessionId.set(sessionId, triggerMessageId)
    }
  }

  for (const event of events) {
    const commandId = getCommandId(event)
    const agentSessionId = getSessionId(event)

    if (commandId) {
      if (!isOwnCommandEvent(event, currentUserId)) continue

      if (!commandGroups.has(commandId)) {
        commandGroups.set(commandId, [])
        commandPositions.set(commandId, result.length)
        result.push({ type: "command_group", commandId, events: [] })
      }
      commandGroups.get(commandId)!.push(event)
    } else if (agentSessionId) {
      const knownTriggerMessageId = triggerBySessionId.get(agentSessionId) ?? null
      const sessionSlotKey = getSessionSlotKey(agentSessionId, knownTriggerMessageId)
      if (event.eventType === "agent_session:started") {
        const nextVersion = (nextVersionBySlot.get(sessionSlotKey) ?? 0) + 1
        nextVersionBySlot.set(sessionSlotKey, nextVersion)
        sessionVersionById.set(agentSessionId, nextVersion)
      }
      const sessionVersion = sessionVersionById.get(agentSessionId) ?? 1

      if (!sessionSlots.has(sessionSlotKey)) {
        sessionSlots.set(sessionSlotKey, { sessionId: agentSessionId, sessionVersion, events: [] })
        sessionSlotPositions.set(sessionSlotKey, result.length)
        result.push({ type: "session_group", sessionId: agentSessionId, sessionVersion, events: [] })
      }

      const slot = sessionSlots.get(sessionSlotKey)!

      if (event.eventType === "agent_session:started" && slot.sessionId !== agentSessionId) {
        slot.sessionId = agentSessionId
        slot.sessionVersion = sessionVersion
        slot.events = [event]
        continue
      }

      if (slot.sessionId !== agentSessionId) {
        continue
      }

      slot.events.push(event)
    } else if (event.eventType === "aside:anchored") {
      if (isOwnCommandEvent(event, currentUserId)) result.push({ type: "event", event })
    } else {
      result.push({ type: "event", event })
    }
  }

  for (const [commandId, events] of commandGroups) {
    const position = commandPositions.get(commandId)!
    result[position] = { type: "command_group", commandId, events }
  }

  for (const [sessionSlotKey, slot] of sessionSlots) {
    const position = sessionSlotPositions.get(sessionSlotKey)!
    result[position] = {
      type: "session_group",
      sessionId: slot.sessionId,
      sessionVersion: slot.sessionVersion,
      events: slot.events,
    }
  }

  return attachAsideAnchors(result)
}

export function attachAsideAnchors(items: TimelineItem[]): TimelineItem[] {
  const anchorIds = new Set<string>()
  for (const item of items) for (const id of itemAnchorIds(item)) anchorIds.add(id)
  const byAnchor = new Map<string, StreamEvent[]>()
  const folded = new Set<TimelineItem>()
  for (const item of items) {
    if (item.type !== "event" || item.event.eventType !== "aside:anchored") continue
    const anchorId = (item.event.payload as AsideAnchoredEventPayload | undefined)?.anchorId
    if (!anchorId || !anchorIds.has(anchorId)) continue
    const rows = byAnchor.get(anchorId) ?? []
    rows.push(item.event)
    byAnchor.set(anchorId, rows)
    folded.add(item)
  }
  if (folded.size === 0) return items
  const placed: TimelineItem[] = []
  for (const item of items) {
    if (folded.has(item)) continue
    const rows = itemAnchorIds(item).flatMap((id) => byAnchor.get(id) ?? [])
    placed.push(
      rows.length > 0 && item.type !== "gap" && item.type !== "skeleton" && item.type !== "day_divider"
        ? { ...item, asideAnchors: rows }
        : item
    )
  }
  return placed
}

function itemAnchorIds(item: TimelineItem): string[] {
  if (item.type === "event") {
    const messageId = (item.event.payload as { messageId?: string })?.messageId
    return messageId ? [item.event.id, messageId] : [item.event.id]
  }
  if (isEventGroup(item)) return item.events.map((event) => event.id)
  return []
}

export interface TimelineItemRenderContext {
  workspaceId: string
  streamId: string
  runFoldStore?: RunFoldStore
  highlightMessageId?: string | null
  firstUnreadEventId?: string
  isDividerDimmed?: boolean
  hideSessionCards?: boolean
  newMessageFlash?: NewMessageFlash
  firstMessageId?: string
  onStopSession?: (sessionId: string) => void
  cancelledFollowUpIds: Set<string>
  delegationStatusPatches: Map<string, DelegationStatusChangedEventPayload>
  subagentStatusPatches: Map<string, StreamEvent>
  subagentThreadRun?: SubagentThreadRun | null
  botAccessStatusPatches: Map<string, BotAccessStatusChangedEventPayload>
  decisionStatusPatches: Map<string, DecisionResolvedEventPayload>
  callEndedPatches: Map<string, CallEndedEventPayload>
  viewerIsMember?: boolean
  batch?: BatchTimelineState
  conversationOverlay?: ConversationOverlayContext
}

function isFirstUnread(item: TimelineItem, firstUnreadEventId?: string): boolean {
  if (!firstUnreadEventId) return false
  if (item.type === "gap" || item.type === "skeleton" || item.type === "day_divider") return false
  if (isEventGroup(item)) return groupAnchorIds(item).includes(firstUnreadEventId)
  return item.event.id === firstUnreadEventId
}

export interface TimelineItemContentProps {
  item: TimelineItem
  ctx: TimelineItemRenderContext
  deferSecondaryHydration: boolean
}

function TimelineItemContentImpl({ item, ctx, deferSecondaryHydration }: TimelineItemContentProps) {
  const showUnreadDivider = isFirstUnread(item, ctx.firstUnreadEventId)
  const isNew = useIsNewMessage(ctx.newMessageFlash, item.type === "event" ? item.event.id : undefined)

  let eventNode: React.ReactNode = null
  if (item.type === "event") {
    eventNode = (
      <EventItem
        event={item.event}
        workspaceId={ctx.workspaceId}
        streamId={ctx.streamId}
        highlightMessageId={ctx.highlightMessageId}
        hideSessionCards={ctx.hideSessionCards}
        isNew={isNew}
        deferSecondaryHydration={deferSecondaryHydration}
        cancelledFollowUpIds={ctx.cancelledFollowUpIds}
        delegationStatusPatches={ctx.delegationStatusPatches}
        subagentStatusPatches={ctx.subagentStatusPatches}
        subagentThreadRun={ctx.subagentThreadRun}
        botAccessStatusPatches={ctx.botAccessStatusPatches}
        decisionStatusPatches={ctx.decisionStatusPatches}
        callEndedPatches={ctx.callEndedPatches}
        viewerIsMember={ctx.viewerIsMember}
        batch={ctx.batch}
        groupContinuation={item.groupContinuation && !showUnreadDivider}
        isFirstMessage={
          ctx.firstMessageId != null && (item.event.payload as { messageId?: string })?.messageId === ctx.firstMessageId
        }
        revival={item.revival}
      />
    )
    if (ctx.runFoldStore) {
      eventNode = (
        <RunFoldProvider store={ctx.runFoldStore} fold={item.runFold}>
          {eventNode}
        </RunFoldProvider>
      )
    }
    const overlayMessageId = (item.event.payload as { messageId?: string })?.messageId
    if (ctx.conversationOverlay && item.conversationRow && overlayMessageId) {
      eventNode = (
        <ConversationOverlayRow
          overlay={ctx.conversationOverlay}
          annotation={item.conversationRow}
          messageId={overlayMessageId}
          messageCreatedAt={item.event.createdAt}
          workspaceId={ctx.workspaceId}
          selectionActive={ctx.batch?.enabled ?? false}
        >
          {eventNode}
        </ConversationOverlayRow>
      )
    }
  }

  const rowContent = (
    <>
      {item.type === "day_divider" && <DayDivider dayStartMs={item.dayStartMs} />}
      {item.type === "command_group" && (
        <div className="px-timeline-gutter" data-event-id={item.events[0]?.id}>
          <CommandEvent events={item.events} workspaceId={ctx.workspaceId} />
        </div>
      )}
      {item.type === "doc_activity_group" && (
        <div data-event-id={item.events[0]?.id}>
          <DocActivityEvent events={item.events} workspaceId={ctx.workspaceId} />
        </div>
      )}
      {item.type === "gap" && (
        <div
          role="status"
          aria-label="Loading missed messages"
          className="flex h-8 items-center gap-2 px-timeline-gutter text-xs text-muted-foreground"
        >
          <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
          <span>Loading {item.missingCount === 1 ? "a missed message" : `${item.missingCount} missed messages`}…</span>
        </div>
      )}
      {item.type === "skeleton" && (
        <div aria-hidden data-testid="older-skeleton-row">
          <MessageRowSkeleton continuation={false} width="w-2/3" className="px-timeline-gutter" />
        </div>
      )}
      {item.type === "session_group" && !ctx.hideSessionCards && (
        <div className="px-timeline-gutter" data-event-id={item.events[0]?.id}>
          <AgentSessionEvent
            events={item.events}
            workspaceId={ctx.workspaceId}
            sessionVersion={item.sessionVersion}
            onStopSession={ctx.onStopSession}
          />
        </div>
      )}
      {item.type === "agent_run_group" && !ctx.hideSessionCards && (
        <div className="relative px-timeline-gutter" data-event-id={item.events[0]?.id}>
          {item.sessions.slice(1).map((session) => (
            <div
              key={session.sessionId}
              aria-hidden
              className="pointer-events-none absolute inset-0"
              data-event-id={session.events[0]?.id}
            />
          ))}
          <AgentRunGroupEvent sessions={item.sessions} unreadCount={item.unreadCount} />
        </div>
      )}
      {eventNode}
      {"asideAnchors" in item &&
        item.asideAnchors?.map((anchor) => (
          <div key={anchor.id} data-event-id={anchor.id}>
            <AsideAnchorEvent event={anchor} workspaceId={ctx.workspaceId} />
          </div>
        ))}
    </>
  )

  return (
    <>
      {showUnreadDivider && <UnreadDivider isDimmed={ctx.isDividerDimmed} />}
      {showUnreadDivider && <div aria-hidden className="h-6" />}
      {rowContent}
    </>
  )
}

function getEventMessageId(event: StreamEvent): string | undefined {
  return (event.payload as { messageId?: string })?.messageId
}

const NO_EVENTS: StreamEvent[] = []

function eventsArrayEqual(a: StreamEvent[], b: StreamEvent[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false
  }
  return true
}

function runFoldEqual(a: RunFold | undefined, b: RunFold | undefined): boolean {
  if (!a || !b) return a === b
  if (a.state === "folded")
    return b.state === "folded" && a.key === b.key && a.hiddenCount === b.hiddenCount && a.unreadCount === b.unreadCount
  return b.state === "open" && a.key === b.key && a.isLast === b.isLast
}

export function timelineItemEqual(a: TimelineItem, b: TimelineItem): boolean {
  if (a === b) return true
  if (a.type !== b.type) return false
  switch (a.type) {
    case "event": {
      const other = b as Extract<TimelineItem, { type: "event" }>
      if (a.event !== other.event || (a.groupContinuation ?? false) !== (other.groupContinuation ?? false)) {
        return false
      }
      if (!eventsArrayEqual(a.asideAnchors ?? NO_EVENTS, other.asideAnchors ?? NO_EVENTS)) return false
      return (
        (a.conversationRow?.conversationId ?? null) === (other.conversationRow?.conversationId ?? null) &&
        (a.conversationRow?.blockStart ?? false) === (other.conversationRow?.blockStart ?? false) &&
        (a.revival?.conversationId ?? null) === (other.revival?.conversationId ?? null) &&
        (a.revival?.topicSummary ?? null) === (other.revival?.topicSummary ?? null) &&
        (a.revival?.previousActivityAt ?? null) === (other.revival?.previousActivityAt ?? null) &&
        runFoldEqual(a.runFold, other.runFold)
      )
    }
    case "command_group": {
      const other = b as Extract<TimelineItem, { type: "command_group" }>
      return (
        a.commandId === other.commandId &&
        eventsArrayEqual(a.events, other.events) &&
        eventsArrayEqual(a.asideAnchors ?? NO_EVENTS, other.asideAnchors ?? NO_EVENTS)
      )
    }
    case "session_group": {
      const other = b as Extract<TimelineItem, { type: "session_group" }>
      return (
        a.sessionId === other.sessionId &&
        a.sessionVersion === other.sessionVersion &&
        eventsArrayEqual(a.events, other.events) &&
        eventsArrayEqual(a.asideAnchors ?? NO_EVENTS, other.asideAnchors ?? NO_EVENTS)
      )
    }
    case "agent_run_group": {
      const other = b as Extract<TimelineItem, { type: "agent_run_group" }>
      return (
        a.unreadCount === other.unreadCount &&
        a.sessions.length === other.sessions.length &&
        a.sessions.every(
          (session, i) =>
            session.sessionId === other.sessions[i]!.sessionId &&
            session.sessionVersion === other.sessions[i]!.sessionVersion &&
            eventsArrayEqual(session.events, other.sessions[i]!.events)
        ) &&
        eventsArrayEqual(a.asideAnchors ?? NO_EVENTS, other.asideAnchors ?? NO_EVENTS)
      )
    }
    case "doc_activity_group": {
      const other = b as Extract<TimelineItem, { type: "doc_activity_group" }>
      return (
        a.docId === other.docId &&
        eventsArrayEqual(a.events, other.events) &&
        eventsArrayEqual(a.asideAnchors ?? NO_EVENTS, other.asideAnchors ?? NO_EVENTS)
      )
    }
    case "gap": {
      const other = b as Extract<TimelineItem, { type: "gap" }>
      return a.afterEventId === other.afterEventId && a.missingCount === other.missingCount
    }
    case "skeleton": {
      const other = b as Extract<TimelineItem, { type: "skeleton" }>
      return a.index === other.index
    }
    case "day_divider": {
      const other = b as Extract<TimelineItem, { type: "day_divider" }>
      return a.dayStartMs === other.dayStartMs
    }
  }
}

export function timelineRowPropsEqual(prev: TimelineItemContentProps, next: TimelineItemContentProps): boolean {
  if (!timelineItemEqual(prev.item, next.item)) return false
  if (prev.deferSecondaryHydration !== next.deferSecondaryHydration) return false
  const p = prev.ctx
  const n = next.ctx
  if (
    p.workspaceId !== n.workspaceId ||
    p.streamId !== n.streamId ||
    p.hideSessionCards !== n.hideSessionCards ||
    p.subagentThreadRun !== n.subagentThreadRun ||
    p.onStopSession !== n.onStopSession ||
    p.runFoldStore !== n.runFoldStore
  ) {
    return false
  }
  const item = next.item
  if (isFirstUnread(item, p.firstUnreadEventId) !== isFirstUnread(item, n.firstUnreadEventId)) return false
  if (isFirstUnread(item, n.firstUnreadEventId) && p.isDividerDimmed !== n.isDividerDimmed) return false

  if (item.type !== "event") return true

  if (p.conversationOverlay !== n.conversationOverlay) return false

  if (item.event.eventType === "agent:follow_up_scheduled") {
    const fid = (item.event.payload as { followUpId?: string })?.followUpId
    if (fid !== undefined && p.cancelledFollowUpIds.has(fid) !== n.cancelledFollowUpIds.has(fid)) return false
  }

  if (item.event.eventType === "delegation:created") {
    const did = (item.event.payload as { delegationId?: string })?.delegationId
    if (
      did !== undefined &&
      !delegationPatchEqual(p.delegationStatusPatches.get(did), n.delegationStatusPatches.get(did))
    )
      return false
  }

  if (item.event.eventType === "subagent:created") {
    const sid = (item.event.payload as { subagentId?: string })?.subagentId
    if (sid !== undefined && p.subagentStatusPatches.get(sid)?.id !== n.subagentStatusPatches.get(sid)?.id) return false
  }

  if (item.event.eventType === "bot_access:requested") {
    if (p.viewerIsMember !== n.viewerIsMember) return false
    const rid = (item.event.payload as { requestId?: string })?.requestId
    if (rid !== undefined && !botAccessPatchEqual(p.botAccessStatusPatches.get(rid), n.botAccessStatusPatches.get(rid)))
      return false
  }

  if (item.event.eventType === "decision:requested") {
    const did = (item.event.payload as { decisionId?: string })?.decisionId
    if (did !== undefined && !decisionPatchEqual(p.decisionStatusPatches.get(did), n.decisionStatusPatches.get(did)))
      return false
  }

  if (item.event.eventType === "call_started") {
    const cid = (item.event.payload as { callId?: string })?.callId
    if (cid !== undefined && !callEndedPatchEqual(p.callEndedPatches.get(cid), n.callEndedPatches.get(cid)))
      return false
  }

  const messageId = getEventMessageId(item.event)
  if ((p.highlightMessageId === messageId) !== (n.highlightMessageId === messageId)) return false
  if ((p.firstMessageId === messageId) !== (n.firstMessageId === messageId)) return false

  const pb = p.batch
  const nb = n.batch
  if ((pb === undefined) !== (nb === undefined)) return false
  if (pb && nb && messageId !== undefined) {
    if (
      pb.enabled !== nb.enabled ||
      pb.onToggleMessage !== nb.onToggleMessage ||
      pb.selectedMessageIds.has(messageId) !== nb.selectedMessageIds.has(messageId) ||
      pb.invalidTargetIds.has(messageId) !== nb.invalidTargetIds.has(messageId) ||
      (pb.hoveredTargetId === messageId) !== (nb.hoveredTargetId === messageId)
    ) {
      return false
    }
  }
  return true
}

function delegationPatchEqual(
  a: DelegationStatusChangedEventPayload | undefined,
  b: DelegationStatusChangedEventPayload | undefined
): boolean {
  if (a === b) return true
  if (!a || !b) return false
  return (
    a.status === b.status &&
    a.claimedByLabel === b.claimedByLabel &&
    a.resultMessageId === b.resultMessageId &&
    a.threadStreamId === b.threadStreamId &&
    a.statusNote === b.statusNote &&
    a.reason === b.reason
  )
}

function decisionPatchEqual(
  a: DecisionResolvedEventPayload | undefined,
  b: DecisionResolvedEventPayload | undefined
): boolean {
  if (a === b) return true
  if (!a || !b) return false
  return a.status === b.status && a.version === b.version && a.resolution?.optionId === b.resolution?.optionId
}

function botAccessPatchEqual(
  a: BotAccessStatusChangedEventPayload | undefined,
  b: BotAccessStatusChangedEventPayload | undefined
): boolean {
  if (a === b) return true
  if (!a || !b) return false
  return a.status === b.status
}

function callEndedPatchEqual(a: CallEndedEventPayload | undefined, b: CallEndedEventPayload | undefined): boolean {
  if (a === b) return true
  if (!a || !b) return false
  return (
    a.durationMs === b.durationMs &&
    a.endedReason === b.endedReason &&
    a.participantUserIds.length === b.participantUserIds.length
  )
}

export const TimelineItemContent = memo(TimelineItemContentImpl, timelineRowPropsEqual)

export function EventList({
  timelineItems,
  isLoading,
  isConfirmedEmpty = true,
  workspaceId,
  streamId,
  highlightMessageId,
  firstUnreadEventId,
  isDividerDimmed,
  hideSessionCards,
  subagentThreadRun,
  newMessageFlash,
  viewerIsMember,
  batch,
  conversationOverlay,
}: EventListProps) {
  const phase = useCoordinatedLoading((loading) => loading.phase)
  const socket = useSocket()
  const stopAgentSession = useStopAgentSession(socket, workspaceId, streamId)

  const handleStopSession = useMemo(() => (sessionId: string) => stopAgentSession(sessionId), [stopAgentSession])

  const itemsWithDividers = useMemo(() => injectDayDividers(timelineItems), [timelineItems])

  if (isLoading) return <TimelineSkeletonRows />

  const firstMessageId = findFirstMessageId(timelineItems)
  const cancelledFollowUpIds = collectCancelledFollowUpIds(timelineItems)
  const delegationStatusPatches = collectDelegationStatusPatches(timelineItems)
  const subagentStatusPatches = collectSubagentStatusPatches(timelineItems)
  const botAccessStatusPatches = collectBotAccessStatusPatches(timelineItems)
  const decisionStatusPatches = collectDecisionStatusPatches(timelineItems)
  const callEndedPatches = collectCallEndedPatches(timelineItems)

  if (timelineItems.length === 0) {
    if (!isConfirmedEmpty) return null
    return (
      <div className="flex h-full items-center justify-center">
        <div className="text-center">
          <p className="text-muted-foreground">No messages yet</p>
          <p className="mt-1 text-sm text-muted-foreground">Start the conversation by sending a message below</p>
        </div>
      </div>
    )
  }

  const ctx: TimelineItemRenderContext = {
    workspaceId,
    streamId,
    highlightMessageId,
    firstUnreadEventId,
    isDividerDimmed,
    hideSessionCards,
    newMessageFlash,
    firstMessageId,
    onStopSession: handleStopSession,
    cancelledFollowUpIds,
    delegationStatusPatches,
    subagentStatusPatches,
    subagentThreadRun,
    botAccessStatusPatches,
    decisionStatusPatches,
    callEndedPatches,
    viewerIsMember,
    batch,
    conversationOverlay,
  }

  return (
    <div className="flex flex-col py-3 sm:py-6 mx-auto max-w-[800px] w-full min-w-0">
      {itemsWithDividers.map((item) => {
        const itemKey = getTimelineItemKey(item)
        return (
          <div key={itemKey} className={isFirstUnread(item, firstUnreadEventId) ? "relative" : undefined}>
            <TimelineItemContent item={item} ctx={ctx} deferSecondaryHydration={phase !== "ready"} />
          </div>
        )
      })}
    </div>
  )
}
