import { useState, type ReactNode } from "react"
import {
  BotIcon,
  MemoryIcon,
  CircleQuestionMark,
  Clock,
  MessageSquareDashed,
  SquareSlash,
  SquareTerminal,
} from "@/components/icons"
import type { StreamEvent } from "@threahq/types"
import { useStopAgentSession } from "@/hooks"
import { isContinuation } from "@/lib/message-grouping"
import { type RenderableMessage } from "@/components/message/message-item"
import { AgentSessionEvent } from "@/components/timeline/agent-session-event"
import { MemoCapturedEvent } from "@/components/timeline/memo-captured-event"
import { MemoPreviewDialog } from "@/components/memo/memo-preview-dialog"
import { FollowUpScheduledEvent } from "@/components/timeline/follow-up-event"
import { DelegationEvent } from "@/components/timeline/delegation-event"
import { SubagentEvent } from "@/components/timeline/subagent-event"
import { DecisionEvent } from "@/components/timeline/decision-event"
import { CommandEvent } from "@/components/timeline/command-event"
import { AsideAnchorEvent } from "@/components/timeline/aside-anchor-event"
import { useSocket, useTrace } from "@/contexts"
import { useWorkspaceStreams } from "@/stores/workspace-store"
import { streamLabel } from "@/lib/streams"
import { matchesDeepLinkTarget } from "@/lib/stream-links"
import { LedgerEventGroup, LedgerEventRow, type LedgerEventDescriptor } from "@/components/board/ledger-row"
import type { BoardEventRow } from "@/lib/board/board-event-rows"
import { coalesceLedgerItems, ledgerEventContent, type LedgerItemKind } from "@/lib/board/ledger"
import type { BranchGrouping, BranchNode, BranchConversationView } from "@/lib/board/branch-grouping"
import { localStartOfDayMs } from "@/lib/dates"

export type BoardRow =
  | { kind: "message"; key: string; message: RenderableMessage; continuation: boolean; displayDepth?: number }
  | { kind: "event"; key: string; row: BoardEventRow; displayDepth?: number }
  | { kind: "ledger-event"; key: string; row: BoardEventRow; displayDepth?: number }
  | { kind: "ledger-event-group"; key: string; rows: BoardEventRow[]; displayDepth?: number }
  | { kind: "seam"; key: string; streamId: string; direction: "down" | "up"; displayDepth?: number }
  | { kind: "branch-group"; key: string; branch: BranchConversationView; displayDepth?: number }
  | { kind: "continue-thread"; key: string; streamId: string; hiddenCount: number; displayDepth?: number }
  | { kind: "day"; key: string; dayStartMs: number; displayDepth?: number }
  | { kind: "unread"; key: "unread"; isDimmed?: boolean; displayDepth?: number }

function branchCarriesMessage(branch: BranchConversationView, messageId: string): boolean {
  if (branch.messages.some((m) => m.id === messageId)) return true
  return branch.children.some((child) => branchCarriesMessage(child, messageId))
}

function eventRowMatches(row: BoardEventRow, target: string): boolean {
  const events = "events" in row ? row.events : [row.event]
  return events.some((event) => matchesDeepLinkTarget(event, target))
}

export function findBoardRowIndex(rows: readonly BoardRow[], target: string): number {
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]
    if (row.kind === "message" && row.message.id === target) return i
    if (row.kind === "branch-group" && branchCarriesMessage(row.branch, target)) return i
    if ((row.kind === "event" || row.kind === "ledger-event") && eventRowMatches(row.row, target)) return i
    if (row.kind === "ledger-event-group" && row.rows.some((r) => eventRowMatches(r, target))) return i
  }
  return -1
}

function rowDayStartMs(row: BoardRow): number | null {
  if ((row.displayDepth ?? 0) !== 0) return null
  switch (row.kind) {
    case "message":
      return localStartOfDayMs(new Date(row.message.createdAt))
    case "event":
      return localStartOfDayMs(new Date(row.row.sortMs))
    case "day":
      return row.dayStartMs
    default:
      return null
  }
}

export function injectBoardDayDividers(rows: BoardRow[]): BoardRow[] {
  const result: BoardRow[] = []
  let currentDayMs: number | null = null
  for (const row of rows) {
    const dayMs = rowDayStartMs(row)
    if (dayMs !== null) {
      if (currentDayMs !== null && dayMs !== currentDayMs) {
        result.push({ kind: "day", key: `day:${dayMs}`, dayStartMs: dayMs })
      }
      currentDayMs = dayMs
    }
    result.push(row)
  }
  return result
}

export function injectUnreadDivider(rows: BoardRow[], markerMessageId: string | null, isDimmed = false): BoardRow[] {
  if (!markerMessageId) return rows
  const index = rows.findIndex((row) => row.kind === "message" && row.message.id === markerMessageId)
  if (index < 0) return rows
  const result = rows.slice()
  result.splice(index, 0, { kind: "unread", key: "unread", isDimmed, displayDepth: rows[index].displayDepth })
  return result
}

export function buildBoardRows(messages: RenderableMessage[], eventRows: BoardEventRow[]): BoardRow[] {
  if (eventRows.length === 0) {
    let prev: RenderableMessage | null = null
    return messages.map((message) => {
      const continuation = prev != null && isContinuation(prev, message)
      prev = message
      return { kind: "message", key: message.id, message, continuation }
    })
  }

  const firstMs = messages.length > 0 ? new Date(messages[0].createdAt).getTime() : Number.NEGATIVE_INFINITY

  type Entry = { t: number; slot: number; message?: RenderableMessage; event?: BoardEventRow }
  const entries: Entry[] = []
  for (const message of messages) entries.push({ t: new Date(message.createdAt).getTime(), slot: 0, message })
  for (const event of eventRows) if (event.sortMs >= firstMs) entries.push({ t: event.sortMs, slot: 1, event })
  entries.sort((a, b) => (a.t !== b.t ? a.t - b.t : a.slot - b.slot))

  const rows: BoardRow[] = []
  let prev: RenderableMessage | null = null
  for (const entry of entries) {
    if (entry.message) {
      const continuation = prev != null && isContinuation(prev, entry.message)
      rows.push({ kind: "message", key: entry.message.id, message: entry.message, continuation })
      prev = entry.message
    } else if (entry.event) {
      rows.push({ kind: "event", key: entry.event.key, row: entry.event })
      prev = null
    }
  }
  return rows
}

export function foldLedgerEventRows(rows: BoardRow[], fullTailStartMessageId: string | null): BoardRow[] {
  const boundary = rows.findIndex((row) => row.kind === "message" && row.message.id === fullTailStartMessageId)
  const end = boundary < 0 ? rows.length : boundary
  if (end === 0) return rows

  const out: BoardRow[] = []
  let segment: BoardRow[] = []
  let segmentDepth: number | null = null

  const flush = () => {
    if (segment.length === 0) return
    const depth = segmentDepth ?? 0
    for (const item of coalesceLedgerItems(segment.map(ledgerItem))) {
      if (item.kind === "event-group") {
        out.push({
          kind: "ledger-event-group",
          key: `ledger-events:${item.events[0].source.key}`,
          rows: item.events.flatMap((event) => (event.row ? [event.row] : [])),
          displayDepth: depth,
        })
        continue
      }
      const { source } = item
      if (source.kind === "event")
        out.push({ kind: "ledger-event", key: source.key, row: source.row, displayDepth: depth })
      else out.push(source)
    }
    segment = []
  }

  for (let index = 0; index < end; index++) {
    const row = rows[index]
    const depth = row.displayDepth ?? 0
    if (segmentDepth !== null && depth !== segmentDepth) flush()
    if (isRunningSessionRow(row)) {
      flush()
      segmentDepth = null
      out.push(row)
      continue
    }
    segmentDepth = depth
    segment.push(row)
  }
  flush()
  out.push(...rows.slice(end))
  return out
}

const SESSION_TERMINAL_EVENT_TYPES = new Set<string>([
  "agent_session:completed",
  "agent_session:failed",
  "agent_session:deleted",
])

export function isRunningSessionRow(row: BoardRow): boolean {
  return (
    row.kind === "event" &&
    row.row.kind === "session" &&
    !row.row.events.some((event) => SESSION_TERMINAL_EVENT_TYPES.has(event.eventType))
  )
}

function ledgerItem(row: BoardRow): { kind: LedgerItemKind; source: BoardRow; row?: BoardEventRow } {
  if (row.kind === "event") return { kind: "event", source: row, row: row.row }
  return { kind: "message", source: row }
}

function messageMs(message: RenderableMessage): number {
  return new Date(message.createdAt).getTime()
}

function subtreeMessageCount(node: BranchNode): number {
  let count = node.messages.length
  for (const child of node.children) count += subtreeMessageCount(child)
  return count
}

function earliestMessageMs(nodes: BranchNode[]): number {
  let min = Number.POSITIVE_INFINITY
  const walk = (node: BranchNode) => {
    for (const message of node.messages) {
      const t = messageMs(message)
      if (t < min) min = t
    }
    for (const child of node.children) walk(child)
  }
  for (const node of nodes) walk(node)
  return min === Number.POSITIVE_INFINITY ? Number.NEGATIVE_INFINITY : min
}

function branchAnchorMs(branch: BranchConversationView): number {
  let min = Number.POSITIVE_INFINITY
  for (const message of branch.messages) {
    const t = messageMs(message)
    if (t < min) min = t
  }
  return min
}

export function buildBranchedBoardRows(
  grouping: BranchGrouping,
  eventRows: BoardEventRow[],
  branchesByForkMessageId: Map<string, BranchConversationView[]>,
  openingMessageId?: string
): BoardRow[] {
  const firstMs = earliestMessageMs(grouping.roots)
  const renderedForkIds = new Set<string>()
  const eventsByStream = new Map<string, BoardEventRow[]>()
  const anchoredEvents: BoardEventRow[] = []
  for (const event of eventRows) {
    if (event.sortMs < firstMs) continue
    if (event.kind === "command") {
      anchoredEvents.push(event)
      continue
    }
    const list = eventsByStream.get(event.streamId)
    if (list) list.push(event)
    else eventsByStream.set(event.streamId, [event])
  }

  const groupedStreamIds = new Set<string>()
  const collectStreamIds = (node: BranchNode) => {
    groupedStreamIds.add(node.streamId)
    for (const child of node.children) collectStreamIds(child)
  }
  for (const node of grouping.roots) collectStreamIds(node)
  const orphanEvents: BoardEventRow[] = [...anchoredEvents]
  for (const [streamId, list] of eventsByStream) {
    if (!groupedStreamIds.has(streamId)) orphanEvents.push(...list)
  }
  orphanEvents.sort((a, b) => a.sortMs - b.sortMs)

  const out: BoardRow[] = []

  const emitChild = (node: BranchNode) => {
    if (node.overflow) {
      out.push({
        kind: "continue-thread",
        key: `continue:${node.streamId}`,
        streamId: node.streamId,
        hiddenCount: subtreeMessageCount(node),
        displayDepth: node.displayDepth,
      })
      return
    }
    emitRun([node])
  }

  function emitRun(nodes: BranchNode[], orphans: BoardEventRow[] = []): void {
    const present = new Set<string>()
    for (const node of nodes) for (const message of node.messages) present.add(message.id)

    type Item = {
      t: number
      slot: number
      depth: number
      message?: RenderableMessage
      event?: BoardEventRow
      child?: BranchNode
    }
    const items: Item[] = []
    for (const event of orphans) items.push({ t: event.sortMs, slot: 2, depth: 0, event })
    const forkChildren = new Map<string, BranchNode[]>()
    for (const node of nodes) {
      for (const message of node.messages)
        items.push({ t: messageMs(message), slot: 0, depth: node.displayDepth, message })
      for (const event of eventsByStream.get(node.streamId) ?? [])
        items.push({ t: event.sortMs, slot: 2, depth: node.displayDepth, event })
      for (const child of node.children) {
        if (child.forkMessageId && present.has(child.forkMessageId)) {
          const list = forkChildren.get(child.forkMessageId)
          if (list) list.push(child)
          else forkChildren.set(child.forkMessageId, [child])
        } else {
          const anchor = child.messages.length > 0 ? messageMs(child.messages[0]) : Number.POSITIVE_INFINITY
          items.push({ t: anchor, slot: 1, depth: child.displayDepth, child })
        }
      }
    }
    items.sort((a, b) => (a.t !== b.t ? a.t - b.t : a.slot - b.slot))

    let prev: RenderableMessage | null = null
    for (const item of items) {
      if (item.message) {
        const continuation = prev != null && isContinuation(prev, item.message)
        out.push({
          kind: "message",
          key: item.message.id,
          message: item.message,
          continuation,
          displayDepth: item.depth,
        })
        prev = item.message
        for (const branch of branchesByForkMessageId.get(item.message.id) ?? []) {
          renderedForkIds.add(item.message.id)
          out.push({ kind: "branch-group", key: `branch:${branch.conversationId}`, branch, displayDepth: item.depth })
          prev = null
        }
        for (const child of forkChildren.get(item.message.id) ?? []) {
          emitChild(child)
          prev = null
        }
      } else if (item.event) {
        out.push({ kind: "event", key: item.event.key, row: item.event, displayDepth: item.depth })
        prev = null
      } else if (item.child) {
        emitChild(item.child)
        prev = null
      }
    }
  }

  const convertedOpener =
    grouping.kind === "soft" &&
    grouping.softSeam?.direction === "down" &&
    grouping.roots[0]?.messages.length === 1 &&
    openingMessageId != null &&
    grouping.roots[0]?.messages[0]?.id === openingMessageId

  if (grouping.kind === "soft" && grouping.softSeam && !convertedOpener) {
    const [runA, runB] = grouping.roots
    const runBStart = runB && runB.messages.length > 0 ? messageMs(runB.messages[0]) : Number.POSITIVE_INFINITY
    if (runA)
      emitRun(
        [runA],
        orphanEvents.filter((event) => event.sortMs < runBStart)
      )
    out.push({
      kind: "seam",
      key: `seam:${grouping.softSeam.streamId}`,
      streamId: grouping.softSeam.streamId,
      direction: grouping.softSeam.direction,
      displayDepth: 0,
    })
    if (runB)
      emitRun(
        [runB],
        orphanEvents.filter((event) => event.sortMs >= runBStart)
      )
  } else {
    emitRun(grouping.roots, orphanEvents)
  }

  const unplaced: BranchConversationView[] = []
  for (const [forkMessageId, branches] of branchesByForkMessageId) {
    if (renderedForkIds.has(forkMessageId)) continue
    unplaced.push(...branches)
  }
  unplaced.sort((a, b) => branchAnchorMs(a) - branchAnchorMs(b))
  for (const branch of unplaced) {
    out.push({ kind: "branch-group", key: `branch:${branch.conversationId}`, branch, displayDepth: 0 })
  }

  return out
}

export function BoardEventRowItem(props: BoardEventRowItemProps) {
  return (
    <div className="-mx-timeline-gutter">
      <BoardEventRowBody {...props} />
    </div>
  )
}

interface BoardEventRowItemProps {
  row: BoardEventRow
  workspaceId: string
  onRedirectSession?: () => void
}

function BoardEventRowBody({ row, workspaceId, onRedirectSession }: BoardEventRowItemProps) {
  switch (row.kind) {
    case "session":
      return (
        <div className="px-timeline-gutter">
          <BoardAgentSessionRow
            events={row.events as StreamEvent[]}
            workspaceId={workspaceId}
            onRedirectSession={onRedirectSession}
          />
        </div>
      )
    case "command":
      return (
        <div className="px-timeline-gutter">
          <CommandEvent events={row.events as StreamEvent[]} workspaceId={workspaceId} />
        </div>
      )
    case "memo":
      return <MemoCapturedEvent event={row.event as StreamEvent} workspaceId={workspaceId} />
    case "aside":
      return <AsideAnchorEvent event={row.event as StreamEvent} workspaceId={workspaceId} />
    case "followUp":
      return (
        <FollowUpScheduledEvent
          event={row.event as StreamEvent}
          workspaceId={workspaceId}
          cancelledByEvent={row.cancelled}
        />
      )
    case "delegation":
      return (
        <DelegationEvent
          event={row.event as StreamEvent}
          workspaceId={workspaceId}
          streamId={row.streamId}
          statusPatch={row.statusPatch}
        />
      )
    case "decision":
      return (
        <DecisionEvent
          event={row.event as StreamEvent}
          workspaceId={workspaceId}
          streamId={row.streamId}
          statusPatch={row.statusPatch}
        />
      )
    case "subagent":
      return (
        <SubagentEvent
          event={row.event as StreamEvent}
          workspaceId={workspaceId}
          statusPatch={row.statusPatch as StreamEvent | undefined}
        />
      )
    default: {
      const exhaustive: never = row
      return exhaustive
    }
  }
}

const LEDGER_EVENT_ICONS: Record<BoardEventRow["kind"], ReactNode> = {
  session: <BotIcon className="size-3" />,
  command: <SquareSlash className="size-3" />,
  memo: <MemoryIcon className="size-3" />,
  followUp: <Clock className="size-3" />,
  delegation: <SquareTerminal className="size-3" />,
  decision: <CircleQuestionMark className="size-3" />,
  subagent: <BotIcon className="size-3" />,
  aside: <MessageSquareDashed className="size-3 text-primary" />,
}

type OpenMemo = { memoId: string; title: string }

function ledgerDescriptor(
  row: BoardEventRow,
  traceUrl: (sessionId: string) => string,
  asideTitle: (asideId: string) => string | null,
  onOpenMemo: (memo: OpenMemo) => void
) {
  const content = ledgerEventContent(row, { traceUrl, asideTitle })
  return {
    key: content.key,
    icon: LEDGER_EVENT_ICONS[content.kind],
    label: content.label,
    meta: content.meta,
    href: content.href,
    onOpen: content.memo ? () => onOpenMemo(content.memo as OpenMemo) : undefined,
  } satisfies LedgerEventDescriptor
}

export function LedgerBoardEventRow({ row, workspaceId }: { row: BoardEventRow; workspaceId: string }) {
  const { getTraceUrl } = useTrace()
  const asideTitle = useAsideTitle(workspaceId)
  const [openMemo, setOpenMemo] = useState<OpenMemo | null>(null)
  const descriptor = ledgerDescriptor(row, getTraceUrl, asideTitle, setOpenMemo)
  return (
    <>
      <LedgerEventRow
        icon={descriptor.icon}
        label={descriptor.label}
        meta={descriptor.meta}
        href={descriptor.href}
        onOpen={descriptor.onOpen}
      />
      <LedgerMemoPreview workspaceId={workspaceId} memo={openMemo} onClose={() => setOpenMemo(null)} />
    </>
  )
}

export function LedgerBoardEventGroup({
  rows,
  workspaceId,
  expanded,
  onToggle,
}: {
  rows: BoardEventRow[]
  workspaceId: string
  expanded: boolean
  onToggle: () => void
}) {
  const { getTraceUrl } = useTrace()
  const asideTitle = useAsideTitle(workspaceId)
  const [openMemo, setOpenMemo] = useState<OpenMemo | null>(null)
  return (
    <>
      <LedgerEventGroup
        events={rows.map((row) => ledgerDescriptor(row, getTraceUrl, asideTitle, setOpenMemo))}
        expanded={expanded}
        onToggle={onToggle}
      />
      <LedgerMemoPreview workspaceId={workspaceId} memo={openMemo} onClose={() => setOpenMemo(null)} />
    </>
  )
}

function useAsideTitle(workspaceId: string): (asideId: string) => string | null {
  const streams = useWorkspaceStreams(workspaceId)
  return (asideId: string) => {
    const aside = streams.find((stream) => stream.id === asideId)
    return aside ? streamLabel(aside) : null
  }
}

function LedgerMemoPreview({
  workspaceId,
  memo,
  onClose,
}: {
  workspaceId: string
  memo: OpenMemo | null
  onClose: () => void
}) {
  return (
    <MemoPreviewDialog
      open={memo !== null}
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
      workspaceId={workspaceId}
      memoId={memo?.memoId ?? ""}
      fallbackTitle={memo?.title ?? ""}
    />
  )
}

function BoardAgentSessionRow({
  events,
  workspaceId,
  onRedirectSession,
}: {
  events: StreamEvent[]
  workspaceId: string
  onRedirectSession?: () => void
}) {
  const running = !events.some((event) => SESSION_TERMINAL_EVENT_TYPES.has(event.eventType))
  if (!running) return <AgentSessionEvent events={events} workspaceId={workspaceId} />
  return <BoardRunningSessionRow events={events} workspaceId={workspaceId} onRedirectSession={onRedirectSession} />
}

function BoardRunningSessionRow({
  events,
  workspaceId,
  onRedirectSession,
}: {
  events: StreamEvent[]
  workspaceId: string
  onRedirectSession?: () => void
}) {
  const socket = useSocket()
  const streamId = events[0]!.streamId
  const stopAgentSession = useStopAgentSession(socket, workspaceId, streamId)
  return (
    <AgentSessionEvent
      events={events}
      workspaceId={workspaceId}
      onStopSession={stopAgentSession}
      onRedirect={onRedirectSession}
    />
  )
}
