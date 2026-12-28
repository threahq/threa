import type { ModelMessage } from "ai"
import {
  formatMsgAuthorTag,
  formatNewMessageForModel,
  isNewSinceReplay,
  maxSequence,
  messageTag,
  replayStored,
  summaryTurn,
  type NewMessageInfo,
  type ReplaySource,
} from "@threahq/agent-runtime"
import type { Querier } from "../../../db"
import { MessageRepository } from "../../messaging"
import type { MessageWithAttachments, StreamContext } from "../context-builder"
import { ConversationSummaryRepository } from "../conversation-summary-repository"
import { AgentSessionRepository } from "../session-repository"
import { formatMessagesWithTemporal } from "./prompt/message-format"
import { listStreamMessageChanges } from "./stream-changes"
import { logger } from "../../../lib/logger"
import { formatInstant } from "@threahq/backend-common"

const REPLAY_CHANGE_LIMIT = 500

export interface ConversationReplay {
  replayed: ModelMessage[]
  newInput: ModelMessage[]
  afterSequence: bigint | null
  seenThroughSequence: bigint | null
  sourceStreamIds: string[]
}

export interface ConversationReplayParams {
  workspaceId: string
  streamId: string
  sessionStreamId: string
  personaId: string
  history: MessageWithAttachments[]
  streamContext: StreamContext
  authorNames: Map<string, string>
  accessibleStreamIds: Set<string> | null
  memoAudienceBrowses: boolean
  expandedSourceStreamIds: ReadonlyMap<string, ReadonlySet<string>>
}

export function atLeast(floor: bigint, value: bigint | null): bigint {
  return value !== null && value > floor ? value : floor
}

export async function withoutDeletedMessages(
  db: Querier,
  workspaceId: string,
  messages: ModelMessage[]
): Promise<ModelMessage[]> {
  const ids = [...new Set(messages.flatMap((message) => messageTag(message)?.messageId ?? []))]
  const deleted = await MessageRepository.findDeletedIds(db, workspaceId, ids)
  if (deleted.size === 0) return messages
  return messages.map((message): ModelMessage => {
    const tagged = messageTag(message)
    return tagged && deleted.has(tagged.messageId)
      ? { role: "user", content: `${formatMsgAuthorTag(tagged.messageId, tagged.authorId)} [Message deleted]` }
      : message
  })
}

function expandedSources(params: ConversationReplayParams, messages: MessageWithAttachments[]): string[] {
  return messages.flatMap((m) =>
    [...(params.expandedSourceStreamIds.get(m.id) ?? [])].filter((id) => id !== params.sessionStreamId)
  )
}

function editNotes(changes: NewMessageInfo[]): NewMessageInfo[] {
  const latestByMessage = new Map<string, NewMessageInfo>()
  for (const change of changes) {
    latestByMessage.delete(change.messageId)
    latestByMessage.set(change.messageId, change)
  }
  return [...latestByMessage.values()]
}

async function bootstrap(
  db: Querier,
  params: ConversationReplayParams,
  ownWindow: MessageWithAttachments[]
): Promise<ConversationReplay> {
  const { workspaceId, sessionStreamId, personaId } = params
  const rolling = await ConversationSummaryRepository.findByStreamAndPersona(
    db,
    workspaceId,
    sessionStreamId,
    personaId
  )
  return {
    replayed: [],
    newInput: [
      ...(rolling?.summary ? [summaryTurn(rolling.summary)] : []),
      ...formatMessagesWithTemporal(params.history, params.streamContext, personaId, params.authorNames),
    ],
    afterSequence: null,
    seenThroughSequence: maxSequence(ownWindow.map((m) => m.sequence)),
    sourceStreamIds: [...new Set(expandedSources(params, params.history))],
  }
}

async function unseenMarker(
  db: Querier,
  params: ConversationReplayParams,
  oldest: MessageWithAttachments | undefined,
  floor: bigint,
  replayedSentIds: Set<string>
): Promise<ModelMessage[]> {
  if (!oldest || oldest.sequence <= floor) return []
  const { workspaceId, sessionStreamId, personaId } = params
  const unseen = await MessageRepository.spanBetweenSequences(db, workspaceId, sessionStreamId, {
    after: floor,
    before: oldest.sequence,
    excludeIds: [...replayedSentIds],
  })
  if (unseen.count === 0) return []
  logger.warn(
    { workspaceId, streamId: sessionStreamId, personaId, unseen: unseen.count, reason: "window_gap" },
    "Replaying with a marker for messages since her last turn that the window can't hold"
  )
  const timezone = params.streamContext.temporal?.timezone ?? "UTC"
  const at = (date: Date | null) => (date ? formatInstant(date, timezone) : "an unknown time")
  const conversations = unseen.conversations === 1 ? "1 conversation" : `${unseen.conversations} conversations`
  const across = unseen.conversations > 0 ? ` across ${conversations},` : ""
  const missed =
    unseen.count === 1
      ? `1 earlier message since your last turn, posted ${at(unseen.firstAt)}, is not shown here.`
      : `${unseen.count} earlier messages since your last turn,${across} posted between ${at(unseen.firstAt)} and ${at(unseen.lastAt)}, are not shown here.`
  return [{ role: "user", content: `[${missed} Only the most recent messages follow.]` }]
}

export async function buildConversationReplay(
  db: Querier,
  params: ConversationReplayParams
): Promise<ConversationReplay> {
  const { workspaceId, sessionStreamId, personaId } = params
  const ownWindow = params.history.filter((m) => m.streamId === sessionStreamId)

  const stored = await AgentSessionRepository.loadConversation(db, workspaceId, {
    streamId: sessionStreamId,
    personaId,
  })
  if (stored.sessions.length === 0 && stored.compactedSessions.length === 0) return bootstrap(db, params, ownWindow)

  const { accessibleStreamIds, memoAudienceBrowses } = params
  const isHidden = (source: ReplaySource) =>
    source.sourceStreamIds.some((id) => !accessibleStreamIds?.has(id)) ||
    (!memoAudienceBrowses && source.audienceBrowses)
  const replay = replayStored(stored, {
    isHidden,
    log: logger.child({ workspaceId, streamId: sessionStreamId, personaId }),
  })
  const { messages, sourceStreamIds, floor, sentMessageIds: replayedSentIds } = replay
  const newMessages = ownWindow.filter((m) => isNewSinceReplay(m, replay, personaId))
  const changes = await listStreamMessageChanges(db, {
    workspaceId,
    streamId: sessionStreamId,
    afterSequence: floor,
    excludeAuthorId: personaId,
    types: ["message_edited", "message_deleted"],
    messagesThroughSequence: floor,
    limit: REPLAY_CHANGE_LIMIT,
  })
  const notes = editNotes(changes)

  return {
    replayed: await withoutDeletedMessages(db, workspaceId, messages),
    newInput: [
      ...notes.map((note): ModelMessage => ({ role: "user", content: formatNewMessageForModel(note) })),
      ...(await unseenMarker(db, params, newMessages[0], floor, replayedSentIds)),
      ...formatMessagesWithTemporal(newMessages, params.streamContext, personaId, params.authorNames),
    ],
    afterSequence: floor,
    seenThroughSequence: maxSequence([...newMessages.map((m) => m.sequence), ...notes.map((n) => n.sequence)], floor),
    sourceStreamIds: [...new Set([...sourceStreamIds, ...expandedSources(params, newMessages)])],
  }
}
