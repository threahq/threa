import {
  STREAM_ROW_SPEC,
  type AsideAnchoredEventPayload,
  type DecisionRequestedEventPayload,
  type DecisionResolvedEventPayload,
  type DelegationStatusChangedEventPayload,
  type MemosCapturedEventPayload,
  type SubagentStatusChangedEventPayload,
} from "@threahq/types"
import type { CachedEvent } from "@/db"
import { getSessionId, getSessionSlotKey, getTriggerMessageId } from "@/components/timeline/session-grouping"
import { getCommandId, isOwnCommandEvent } from "@/components/timeline/command-grouping"

export type BoardEventRow =
  | { kind: "session"; key: string; sortMs: number; streamId: string; events: CachedEvent[] }
  | { kind: "memo"; key: string; sortMs: number; streamId: string; event: CachedEvent }
  | { kind: "followUp"; key: string; sortMs: number; streamId: string; event: CachedEvent; cancelled: boolean }
  | { kind: "command"; key: string; sortMs: number; streamId: string; events: CachedEvent[] }
  | { kind: "aside"; key: string; sortMs: number; streamId: string; event: CachedEvent }
  | {
      kind: "delegation"
      key: string
      sortMs: number
      streamId: string
      event: CachedEvent
      statusPatch?: DelegationStatusChangedEventPayload
    }
  | {
      kind: "decision"
      key: string
      sortMs: number
      streamId: string
      event: CachedEvent
      statusPatch?: DecisionResolvedEventPayload
    }
  | {
      kind: "subagent"
      key: string
      sortMs: number
      streamId: string
      event: CachedEvent
      statusPatch?: CachedEvent
    }

export interface ResolveBoardEventRowsCtx {
  conversationId: string
  memberMessageIds: Set<string>
  currentUserId?: string | null
  archivedAsideIds?: ReadonlySet<string>
}

function timeMs(event: CachedEvent): number {
  return new Date(event.createdAt).getTime()
}

export function resolveBoardEventRows(events: CachedEvent[], ctx: ResolveBoardEventRowsCtx): BoardEventRow[] {
  const cancelledFollowUpIds = new Set<string>()
  const delegationStatusPatches = new Map<string, { payload: DelegationStatusChangedEventPayload; atMs: number }>()
  const subagentStatusPatches = new Map<string, { event: CachedEvent; atMs: number }>()
  const decisionStatusPatches = new Map<string, DecisionResolvedEventPayload>()
  for (const event of events) {
    if (event.eventType === "agent:follow_up_cancelled") {
      const followUpId = (event.payload as { followUpId?: string })?.followUpId
      if (followUpId) cancelledFollowUpIds.add(followUpId)
      continue
    }
    if (event.eventType === "delegation:status_changed") {
      const payload = event.payload as DelegationStatusChangedEventPayload | undefined
      if (!payload?.delegationId) continue
      const atMs = timeMs(event)
      const existing = delegationStatusPatches.get(payload.delegationId)
      if (!existing || atMs >= existing.atMs) delegationStatusPatches.set(payload.delegationId, { payload, atMs })
      continue
    }
    if (event.eventType === "decision:resolved") {
      const payload = event.payload as DecisionResolvedEventPayload | undefined
      if (!payload?.decisionId) continue
      const existing = decisionStatusPatches.get(payload.decisionId)
      if (!existing || payload.version >= existing.version) decisionStatusPatches.set(payload.decisionId, payload)
      continue
    }
    if (event.eventType === "subagent:status_changed") {
      const subagentId = (event.payload as SubagentStatusChangedEventPayload | undefined)?.subagentId
      if (!subagentId) continue
      const atMs = timeMs(event)
      const existing = subagentStatusPatches.get(subagentId)
      if (!existing || atMs >= existing.atMs) subagentStatusPatches.set(subagentId, { event, atMs })
    }
  }

  const sessions = new Map<string, { events: CachedEvent[]; trigger: string | null }>()
  const commands = new Map<
    string,
    { events: CachedEvent[]; dispatched: CachedEvent | null; conversation: string | null }
  >()
  const rows: BoardEventRow[] = []

  for (const event of events) {
    if (STREAM_ROW_SPEC[event.eventType].grouping === "command") {
      const commandId = getCommandId(event)
      if (!commandId) continue
      if (!isOwnCommandEvent(event, ctx.currentUserId)) continue
      let command = commands.get(commandId)
      if (!command) {
        command = { events: [], dispatched: null, conversation: null }
        commands.set(commandId, command)
      }
      command.events.push(event)
      if (event.eventType === "command_dispatched") {
        command.dispatched = event
        command.conversation = (event.payload as { conversationId?: string })?.conversationId ?? null
      }
      continue
    }
    if (event.eventType === "aside:anchored") {
      const payload = event.payload as AsideAnchoredEventPayload | undefined
      if (payload?.conversationId !== ctx.conversationId) continue
      if (!isOwnCommandEvent(event, ctx.currentUserId)) continue
      if (payload?.asideId && ctx.archivedAsideIds?.has(payload.asideId)) continue
      rows.push({ kind: "aside", key: event.id, sortMs: timeMs(event), streamId: event.streamId, event })
      continue
    }
    if (event.eventType === "decision:requested") {
      const payload = event.payload as DecisionRequestedEventPayload | undefined
      if (!payload?.triggerMessageId || !ctx.memberMessageIds.has(payload.triggerMessageId)) continue
      rows.push({
        kind: "decision",
        key: event.id,
        sortMs: timeMs(event),
        streamId: event.streamId,
        event,
        statusPatch: decisionStatusPatches.get(payload.decisionId),
      })
      continue
    }
    const ref = STREAM_ROW_SPEC[event.eventType].conversationRef
    if (ref === "trigger-message") {
      const sessionId = getSessionId(event)
      if (!sessionId) continue
      let session = sessions.get(sessionId)
      if (!session) {
        session = { events: [], trigger: null }
        sessions.set(sessionId, session)
      }
      session.events.push(event)
      const trigger = getTriggerMessageId(event)
      if (trigger) session.trigger = trigger
    } else if (ref === "source-conversation") {
      const payload = event.payload as { conversationId?: string; sourceConversationId?: string }
      const target = payload?.conversationId ?? payload?.sourceConversationId ?? null
      if (event.eventType === "memos:captured" && target === null) {
        const memos = (event.payload as MemosCapturedEventPayload | undefined)?.memos ?? []
        const belongs = memos.some((memo) =>
          memo.sourceMessageIds.some((messageId) => ctx.memberMessageIds.has(messageId))
        )
        if (!belongs) continue
        rows.push({ kind: "memo", key: event.id, sortMs: timeMs(event), streamId: event.streamId, event })
        continue
      }
      if (target !== ctx.conversationId) continue
      if (event.eventType === "memos:captured") {
        rows.push({ kind: "memo", key: event.id, sortMs: timeMs(event), streamId: event.streamId, event })
      } else if (event.eventType === "agent:follow_up_scheduled") {
        const followUpId = (event.payload as { followUpId?: string })?.followUpId
        rows.push({
          kind: "followUp",
          key: event.id,
          sortMs: timeMs(event),
          streamId: event.streamId,
          event,
          cancelled: followUpId ? cancelledFollowUpIds.has(followUpId) : false,
        })
      } else if (event.eventType === "delegation:created") {
        const delegationId = (event.payload as { delegationId?: string })?.delegationId
        rows.push({
          kind: "delegation",
          key: event.id,
          sortMs: timeMs(event),
          streamId: event.streamId,
          event,
          statusPatch: delegationId ? delegationStatusPatches.get(delegationId)?.payload : undefined,
        })
      } else if (event.eventType === "subagent:created") {
        const subagentId = (event.payload as { subagentId?: string })?.subagentId
        rows.push({
          kind: "subagent",
          key: event.id,
          sortMs: timeMs(event),
          streamId: event.streamId,
          event,
          statusPatch: subagentId ? subagentStatusPatches.get(subagentId)?.event : undefined,
        })
      }
    }
  }

  const bySlot = new Map<string, { events: CachedEvent[]; startMs: number }>()
  for (const [sessionId, session] of sessions) {
    if (!session.trigger || !ctx.memberMessageIds.has(session.trigger)) continue
    const ordered = [...session.events].sort((a, b) => timeMs(a) - timeMs(b))
    const started = ordered.find((event) => event.eventType === "agent_session:started")
    const startMs = started ? timeMs(started) : timeMs(ordered[0])
    const slotKey = getSessionSlotKey(sessionId, session.trigger)
    const existing = bySlot.get(slotKey)
    if (!existing || startMs > existing.startMs) bySlot.set(slotKey, { events: ordered, startMs })
  }
  for (const [slotKey, slot] of bySlot) {
    rows.push({
      kind: "session",
      key: slotKey,
      sortMs: timeMs(slot.events[0]),
      streamId: slot.events[0].streamId,
      events: slot.events,
    })
  }

  for (const [commandId, command] of commands) {
    if (!command.dispatched || command.conversation !== ctx.conversationId) continue
    const ordered = [...command.events].sort((a, b) => timeMs(a) - timeMs(b))
    rows.push({
      kind: "command",
      key: commandId,
      sortMs: timeMs(command.dispatched),
      streamId: command.dispatched.streamId,
      events: ordered,
    })
  }

  rows.sort((a, b) => a.sortMs - b.sortMs)
  return rows
}
