import type {
  ConversationMapConversation,
  ConversationMapDay,
  ConversationWithStaleness,
  StreamConversationMap,
} from "@threahq/types"
import { foldForSearch } from "@/lib/fuzzy"
import { isOlderTitleRevision } from "@/lib/title-merge"

export const CONVERSATION_COLOR_COUNT = 8

export function conversationColor(colorIndex: number | undefined, alpha?: number): string {
  const channels =
    colorIndex === undefined
      ? "var(--muted-foreground)"
      : `var(--conversation-${(colorIndex % CONVERSATION_COLOR_COUNT) + 1})`
  return alpha != null ? `hsl(${channels} / ${alpha})` : `hsl(${channels})`
}

export type OverlayConversation = Omit<ConversationMapConversation, "topicSummaryRevision">

export interface ConversationOverlayModel {
  conversations: OverlayConversation[]
  conversationsById: Map<string, OverlayConversation>
  colorIndexById: Map<string, number>
  conversationIdByMessageId: Map<string, string>
  memberConversations: ConversationWithStaleness[]
  firstDayById: Map<string, string>
  firstMessageIdById: Map<string, string>
  recentFromDay: string | null
  days: ConversationMapDay[]
}

export interface ConversationOverlaySources {
  streamId: string
  map: StreamConversationMap | undefined
  listed: readonly ConversationWithStaleness[]
  resolved: readonly ConversationWithStaleness[]
  mapPending: boolean
  recentMessageBudget: number
}

const byCreation = (a: { createdAt: string; id: string }, b: { createdAt: string; id: string }) =>
  a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)

function fromMember(
  conversation: ConversationWithStaleness,
  mapped: ConversationMapConversation | undefined
): OverlayConversation {
  const mapTitleIsNewer =
    mapped !== undefined && !isOlderTitleRevision(mapped.topicSummaryRevision, conversation.topicSummaryRevision)
  return {
    id: conversation.id,
    streamId: conversation.streamId,
    topicSummary: mapTitleIsNewer ? mapped.topicSummary : conversation.topicSummary,
    status: conversation.status,
    createdAt: conversation.createdAt,
    lastActivityAt: conversation.lastActivityAt,
    messageCount: conversation.messageIds.length,
  }
}

function fromMap({ topicSummaryRevision: _, ...row }: ConversationMapConversation): OverlayConversation {
  return row
}

export function streamDays(map: StreamConversationMap | undefined, streamId: string): ConversationMapDay[] {
  if (!map) return []
  const ownIds = new Set(map.conversations.filter((c) => c.streamId === streamId).map((c) => c.id))
  return map.days.filter((day) => ownIds.has(day.conversationId))
}

export function conversationsActiveOn(
  days: readonly ConversationMapDay[],
  onDays: ReadonlySet<string>,
  knownIds: ReadonlySet<string>
): string[] {
  const ids = new Set<string>()
  for (const day of days) {
    if (onDays.has(day.day) && !knownIds.has(day.conversationId)) ids.add(day.conversationId)
  }
  return [...ids].sort()
}

export function recentWindowStart(days: readonly ConversationMapDay[], messageBudget: number): string | null {
  const totals = new Map<string, number>()
  for (const row of days) totals.set(row.day, (totals.get(row.day) ?? 0) + row.count)
  const ordered = [...totals.keys()]
  let start: string | null = null
  let count = 0
  for (let i = ordered.length - 1; i >= 0; i--) {
    count += totals.get(ordered[i]) ?? 0
    if (start !== null && count > messageBudget) break
    start = ordered[i]
  }
  return start
}

export function buildConversationOverlayModel({
  streamId,
  map,
  listed,
  resolved,
  mapPending,
  recentMessageBudget,
}: ConversationOverlaySources): ConversationOverlayModel {
  const mapRows = new Map(
    (map?.conversations ?? []).filter((c) => c.streamId === streamId).map((c) => [c.id, c] as const)
  )
  const members = new Map<string, ConversationWithStaleness>()
  for (const conversation of [...listed, ...resolved]) {
    if (conversation.streamId === streamId && !members.has(conversation.id)) members.set(conversation.id, conversation)
  }

  const conversationsById = new Map<string, OverlayConversation>()
  for (const row of mapRows.values()) conversationsById.set(row.id, fromMap(row))
  for (const member of members.values()) conversationsById.set(member.id, fromMember(member, mapRows.get(member.id)))
  const everyConversation = [...conversationsById.values()].sort(byCreation)
  const conversations = everyConversation.filter((conversation) => conversation.messageCount > 0)

  const colorIndexById = new Map<string, number>()
  if (map !== undefined || !mapPending) {
    everyConversation.forEach((conversation, index) =>
      colorIndexById.set(conversation.id, index % CONVERSATION_COLOR_COUNT)
    )
  }

  const conversationIdByMessageId = new Map<string, string>()
  for (const member of members.values()) {
    for (const messageId of member.messageIds) conversationIdByMessageId.set(messageId, member.id)
  }
  const memberConversations = [...members.values()].sort(byCreation)

  const days = streamDays(map, streamId)
  const firstDayById = new Map<string, string>()
  const firstMessageIdById = new Map<string, string>()
  for (const day of days) {
    if (firstDayById.has(day.conversationId)) continue
    firstDayById.set(day.conversationId, day.day)
    firstMessageIdById.set(day.conversationId, day.firstMessageId)
  }

  return {
    conversations,
    conversationsById,
    colorIndexById,
    conversationIdByMessageId,
    memberConversations,
    firstDayById,
    firstMessageIdById,
    recentFromDay: recentWindowStart(days, recentMessageBudget),
    days,
  }
}

export function foldedMonthOf(model: ConversationOverlayModel, conversationId: string): string | null {
  const firstDay = model.firstDayById.get(conversationId)
  if (model.recentFromDay === null || firstDay === undefined || firstDay >= model.recentFromDay) return null
  return firstDay.slice(0, 7)
}

export type ConversationListEntry =
  | { kind: "month"; month: string; count: number; conversations: OverlayConversation[] }
  | { kind: "conversation"; conversation: OverlayConversation }

export function groupConversationList(
  model: ConversationOverlayModel,
  conversations: readonly OverlayConversation[] = model.conversations
): ConversationListEntry[] {
  const months = new Map<string, OverlayConversation[]>()
  const recent: ConversationListEntry[] = []
  for (const conversation of conversations) {
    const month = foldedMonthOf(model, conversation.id)
    if (month === null) recent.push({ kind: "conversation", conversation })
    else months.set(month, [...(months.get(month) ?? []), conversation])
  }
  const folded: ConversationListEntry[] = [...months]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([month, members]) => ({ kind: "month", month, count: members.length, conversations: members }))
  return [...folded, ...recent]
}

export function conversationMatchesQuery(foldedTitle: string, query: string): boolean {
  const wanted = foldForSearch(query.trim())
  return wanted === "" || foldedTitle.includes(wanted)
}

export function keepNewestRows(
  entries: readonly ConversationListEntry[],
  limit: number
): { entries: ConversationListEntry[]; omitted: number } {
  const kept: ConversationListEntry[] = []
  let budget = limit
  let omitted = 0
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i]
    const size = entry.kind === "month" ? entry.conversations.length : 1
    const take = Math.min(size, budget)
    budget -= take
    omitted += size - take
    if (take === 0) continue
    kept.unshift(
      entry.kind === "month" && take < size
        ? { ...entry, conversations: entry.conversations.slice(size - take) }
        : entry
    )
  }
  return { entries: kept, omitted }
}

export interface MonthFolds {
  open: ReadonlySet<string>
  heldClosed: ReadonlySet<string>
}

export const FOLDED_MONTHS: MonthFolds = { open: new Set(), heldClosed: new Set() }

export function followMonthFolds(folds: MonthFolds, autoMonths: ReadonlySet<string>): MonthFolds {
  const opening = [...autoMonths].filter((month) => !folds.open.has(month) && !folds.heldClosed.has(month))
  const released = [...folds.heldClosed].filter((month) => !autoMonths.has(month))
  if (opening.length === 0 && released.length === 0) return folds
  return {
    open: new Set([...folds.open, ...opening]),
    heldClosed: new Set([...folds.heldClosed].filter((month) => autoMonths.has(month))),
  }
}

export function toggleMonthFold(folds: MonthFolds, month: string, autoMonths: ReadonlySet<string>): MonthFolds {
  if (folds.open.has(month)) {
    return {
      open: new Set([...folds.open].filter((m) => m !== month)),
      heldClosed: autoMonths.has(month) ? new Set([...folds.heldClosed, month]) : folds.heldClosed,
    }
  }
  return {
    open: new Set([...folds.open, month]),
    heldClosed: new Set([...folds.heldClosed].filter((m) => m !== month)),
  }
}

export function sortConversationsByTemporalProximity(
  conversations: readonly ConversationWithStaleness[],
  messageCreatedAt: string
): ConversationWithStaleness[] {
  const messageTime = Date.parse(messageCreatedAt)
  if (!Number.isFinite(messageTime)) throw new RangeError(`Invalid message createdAt: ${messageCreatedAt}`)

  return conversations
    .map((conversation) => {
      const createdAt = Date.parse(conversation.createdAt)
      if (!Number.isFinite(createdAt)) {
        throw new RangeError(`Invalid conversation createdAt: ${conversation.createdAt}`)
      }
      return { conversation, createdAt }
    })
    .sort(
      (a, b) =>
        Math.abs(a.createdAt - messageTime) - Math.abs(b.createdAt - messageTime) ||
        a.createdAt - b.createdAt ||
        a.conversation.id.localeCompare(b.conversation.id)
    )
    .map(({ conversation }) => conversation)
}

export function buildMessageConversationMap(conversations: ConversationWithStaleness[]): Map<string, string> {
  const map = new Map<string, string>()
  for (const conversation of conversations) {
    for (const messageId of conversation.secondaryMessageIds) map.set(messageId, conversation.id)
  }
  for (const conversation of conversations) {
    for (const messageId of conversation.messageIds) map.set(messageId, conversation.id)
  }
  return map
}

export interface ConversationRevival {
  conversationId: string
  streamId: string
  topicSummary: string | null
  previousActivityAt?: string
}

export interface ConversationRowAnnotation {
  conversationId: string | null
  blockStart: boolean
}

export interface ConversationOverlayContext {
  model: ConversationOverlayModel
  focusedConversationId: string | null
  onToggleFocus: (conversationId: string) => void
  onReassignMessage: (messageId: string, toConversationId: string | null) => void
  pendingMessageIds: ReadonlySet<string>
  observeRow: (element: HTMLElement, conversationId: string) => () => void
}
