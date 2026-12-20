import type { ModelMessage } from "ai"
import { formatNewMessageForModel, type NewMessageInfo } from "@threahq/agent-runtime"
import type { Querier } from "../../../db"
import { MessageRepository } from "../../messaging"
import type { MessageWithAttachments, StreamContext } from "../context-builder"
import { ConversationSummaryRepository } from "../conversation-summary-repository"
import { AgentSessionRepository, type StoredConversation } from "../session-repository"
import { formatMessagesWithTemporal } from "./prompt/message-format"
import { listStreamMessageChanges } from "./stream-changes"
import { formatMsgAuthorTag, MSG_AUTHOR_TAG } from "../pointer-tags"
import { logger } from "../../../lib/logger"
import { formatInstant } from "@threahq/backend-common"

const REPLAY_CHANGE_LIMIT = 500

const HIDDEN_PART =
  "[An earlier part of this conversation is hidden here because it drew on sources this audience can't see.]"

const UNREADABLE_PART = "[An earlier part of this conversation couldn't be restored and is left out here.]"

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

type Omission =
  | "compaction_inaccessible"
  | "compaction_unreadable"
  | "transcript_inaccessible"
  | "transcript_unreadable"

interface CarriedSource {
  sourceStreamIds: string[]
  audienceBrowses: boolean
}

export function atLeast(floor: bigint, value: bigint | null): bigint {
  return value !== null && value > floor ? value : floor
}

function maxSequence(values: Iterable<bigint>, floor: bigint | null = null): bigint | null {
  let max = floor
  for (const value of values) if (max === null || value > max) max = value
  return max
}

export function summaryTurn(summary: string): ModelMessage {
  return {
    role: "user",
    content: `[Your summary of the earlier part of this conversation, written when it grew long. Everything after this turn continues from it.]\n\n${summary}`,
  }
}

function messageTag(message: ModelMessage): { messageId: string; authorId: string } | null {
  if (message.role !== "user" || typeof message.content !== "string") return null
  const groups = MSG_AUTHOR_TAG.exec(message.content)?.groups
  return groups ? { messageId: groups.messageId!, authorId: groups.authorId! } : null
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

function replayStored(
  stored: StoredConversation,
  params: ConversationReplayParams
): { messages: ModelMessage[]; sourceStreamIds: string[]; floor: bigint } {
  const { workspaceId, sessionStreamId, personaId, accessibleStreamIds, memoAudienceBrowses } = params
  const hidden = (source: CarriedSource) =>
    source.sourceStreamIds.some((id) => !accessibleStreamIds?.has(id)) ||
    (!memoAudienceBrowses && source.audienceBrowses)

  const messages: ModelMessage[] = []
  const sourceStreamIds = new Set<string>()
  const omit = (reason: Omission, sessionId: string | undefined) => {
    logger.warn(
      { workspaceId, streamId: sessionStreamId, personaId, sessionId, reason },
      "Replaying a placeholder for part of the stored conversation"
    )
    const placeholder = reason.endsWith("_inaccessible") ? HIDDEN_PART : UNREADABLE_PART
    if (messages.at(-1)?.content !== placeholder) messages.push({ role: "user", content: placeholder })
  }
  const carry = (source: CarriedSource, replayed: ModelMessage[]) => {
    messages.push(...replayed)
    for (const id of source.sourceStreamIds) sourceStreamIds.add(id)
  }

  const throughSessionId = stored.compactedSessions.at(-1)?.id
  if (stored.compaction) {
    if (hidden(stored.compaction)) omit("compaction_inaccessible", throughSessionId)
    else carry(stored.compaction, [summaryTurn(stored.compaction.summary)])
  } else if (throughSessionId) {
    omit("compaction_unreadable", throughSessionId)
  }

  let floor = maxSequence(stored.compactedSessions.flatMap((s) => s.lastSeenSequence ?? []))
  for (const session of stored.sessions) {
    const { transcript } = session
    if (!transcript) {
      omit("transcript_unreadable", session.id)
    } else {
      if (transcript.afterSequence !== floor) {
        logger.warn(
          { workspaceId, streamId: sessionStreamId, personaId, sessionId: session.id, floor: floor?.toString() },
          "Replaying across a gap left by a turn that is no longer in the conversation"
        )
      }
      if (hidden(transcript)) omit("transcript_inaccessible", session.id)
      else carry(transcript, transcript.messages)
    }
    floor = maxSequence(session.lastSeenSequence === null ? [] : [session.lastSeenSequence], floor)
  }

  return { messages, sourceStreamIds: [...sourceStreamIds], floor: floor ?? 0n }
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

  const { messages, sourceStreamIds, floor } = replayStored(stored, params)
  const replayedSentIds = new Set([...stored.compactedSessions, ...stored.sessions].flatMap((s) => s.sentMessageIds))
  const newMessages = ownWindow.filter(
    (m) => m.sequence > floor && !(m.authorId === personaId && replayedSentIds.has(m.id))
  )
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
