import type { ModelMessage } from "ai"
import { MSG_AUTHOR_TAG, formatMsgAuthorTag } from "./pointer-tags"

const HIDDEN_PART =
  "[An earlier part of this conversation is hidden here because it drew on sources this audience can't see.]"

const UNREADABLE_PART = "[An earlier part of this conversation couldn't be restored and is left out here.]"

export interface ReplaySource {
  sourceStreamIds: string[]
  audienceBrowses: boolean
}

export interface ReplayTranscript extends ReplaySource {
  messages: ModelMessage[]
  afterSequence?: bigint | null
}

export interface ReplayCompaction extends ReplaySource {
  summary: string
}

export interface ReplayChainSession {
  id: string
  lastSeenSequence: bigint | null
  sentMessageIds: string[]
}

export interface ReplaySession extends ReplayChainSession {
  transcript: ReplayTranscript | null
}

export interface ReplayConversation {
  compaction: ReplayCompaction | null
  compactedSessions: ReplayChainSession[]
  sessions: ReplaySession[]
}

export interface ReplayLog {
  warn(fields: Record<string, unknown>, message: string): void
}

export interface StoredReplay {
  messages: ModelMessage[]
  sourceStreamIds: string[]
  floor: bigint
  sentMessageIds: Set<string>
}

type Omission =
  | "compaction_inaccessible"
  | "compaction_unreadable"
  | "transcript_inaccessible"
  | "transcript_unreadable"

export function maxSequence(values: Iterable<bigint>, floor: bigint | null = null): bigint | null {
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

export function messageTag(message: ModelMessage): { messageId: string; authorId: string } | null {
  if (message.role !== "user") return null
  const text =
    typeof message.content === "string"
      ? message.content
      : message.content.flatMap((part) => (part.type === "text" ? [part.text] : []))[0]
  if (text === undefined) return null
  const groups = MSG_AUTHOR_TAG.exec(text)?.groups
  return groups ? { messageId: groups.messageId!, authorId: groups.authorId! } : null
}

export function maskDeletedMessages(messages: ModelMessage[], deletedIds: ReadonlySet<string>): ModelMessage[] {
  if (deletedIds.size === 0) return messages
  return messages.map((message): ModelMessage => {
    const tagged = messageTag(message)
    return tagged && deletedIds.has(tagged.messageId)
      ? { role: "user", content: `${formatMsgAuthorTag(tagged.messageId, tagged.authorId)} [Message deleted]` }
      : message
  })
}

export function replayStored(
  stored: ReplayConversation,
  options: { isHidden: (source: ReplaySource) => boolean; log: ReplayLog }
): StoredReplay {
  const { isHidden, log } = options
  const messages: ModelMessage[] = []
  const sourceStreamIds = new Set<string>()
  const omit = (reason: Omission, sessionId: string | undefined) => {
    log.warn({ sessionId, reason }, "Replaying a placeholder for part of the stored conversation")
    const placeholder = reason.endsWith("_inaccessible") ? HIDDEN_PART : UNREADABLE_PART
    if (messages.at(-1)?.content !== placeholder) messages.push({ role: "user", content: placeholder })
  }
  const carry = (source: ReplaySource, replayed: ModelMessage[]) => {
    messages.push(...replayed)
    for (const id of source.sourceStreamIds) sourceStreamIds.add(id)
  }

  const throughSessionId = stored.compactedSessions.at(-1)?.id
  if (stored.compaction) {
    if (isHidden(stored.compaction)) omit("compaction_inaccessible", throughSessionId)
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
      if (transcript.afterSequence !== undefined && transcript.afterSequence !== floor) {
        log.warn(
          { sessionId: session.id, floor: floor?.toString() },
          "Replaying across a gap left by a turn that is no longer in the conversation"
        )
      }
      if (isHidden(transcript)) omit("transcript_inaccessible", session.id)
      else carry(transcript, transcript.messages)
    }
    floor = maxSequence(session.lastSeenSequence === null ? [] : [session.lastSeenSequence], floor)
  }

  return {
    messages,
    sourceStreamIds: [...sourceStreamIds],
    floor: floor ?? 0n,
    sentMessageIds: new Set([...stored.compactedSessions, ...stored.sessions].flatMap((s) => s.sentMessageIds)),
  }
}

export function isNewSinceReplay(
  message: { id: string; authorId: string; sequence: bigint },
  replay: Pick<StoredReplay, "floor" | "sentMessageIds">,
  personaId: string
): boolean {
  return message.sequence > replay.floor && !(message.authorId === personaId && replay.sentMessageIds.has(message.id))
}
