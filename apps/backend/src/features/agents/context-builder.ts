import type { Querier } from "../../db"
import type {
  AuthorType,
  StreamType,
  UserPreferences,
  ExtractionContentType,
  ExtractionSourceType,
  PdfSizeTier,
  ChartData,
  TableData,
  DiagramData,
} from "@threahq/types"
import {
  StreamTypes,
  AuthorTypes,
  ExtractionSourceTypes,
  PdfSizeTiers,
  InjectionStrategies,
  DEFAULT_USER_PREFERENCES,
} from "@threahq/types"
import { StreamRepository, StreamMemberRepository, type Stream } from "../streams"
import { listHostedDocs, type HostedDoc } from "../docs"
import { MessageRepository, type Message } from "../messaging"
import { UserRepository } from "../workspaces"
import { AttachmentRepository } from "../attachments"
import { AttachmentExtractionRepository, type PdfSection } from "../attachments"
import { enrichMessagesWithLinkPreviews } from "../link-previews"
import { getUtcOffset, type TemporalContext, type ParticipantTemporal } from "@threahq/backend-common"
import { DEFAULT_CONTEXT_WINDOW_MESSAGES } from "./context-window-policy"
import { findThreadAnchorContext } from "./thread-anchor-context"
import { truncateCodePoints } from "../../lib/truncate"

export interface Participant {
  id: string
  name: string
  role?: string
}

export interface AnchorMessage {
  id: string
  streamId: string
  content: string
  authorName: string
}

export interface ThreadPathEntry {
  streamId: string
  displayName: string | null
  anchorMessage: AnchorMessage | null
}

export interface AttachmentContext {
  id: string
  filename: string
  mimeType: string
  extraction: {
    contentType: ExtractionContentType
    summary: string
    fullText: string | null
    structuredData: ChartData | TableData | DiagramData | null
    sourceType: ExtractionSourceType
    pdfMetadata?: {
      totalPages: number
      sizeTier: PdfSizeTier
      sections?: PdfSection[]
    }
    excelMetadata?: {
      totalSheets: number
      totalRows: number
      totalCells: number
      sheets: Array<{
        name: string
        rows: number
        columns: number
        headers: string[]
        columnTypes: string[]
        sampleRows: string[][]
      }>
    }
  } | null
}

export interface MessageWithAttachments extends Message {
  attachments?: AttachmentContext[]
}

export interface StreamContext {
  streamType: StreamType
  streamInfo: {
    id: string
    name: string | null
    description: string | null
    slug: string | null
  }
  participants?: Participant[]
  conversationHistory: MessageWithAttachments[]
  pinnedHistoryPrefix?: number
  threadContext?: {
    depth: number
    path: ThreadPathEntry[]
  }
  temporal?: TemporalContext
  participantTimezones?: ParticipantTemporal[]
  docs?: HostedDoc[]
}

export interface BuildStreamContextOptions {
  preferences?: UserPreferences
  deviceTimezone?: string
  maxMessages?: number
  maxChars?: number
  currentTime?: Date
  triggerMessageId?: string
  includeAttachments?: boolean
  includeLinkPreviews?: boolean
  docScope?: { hostStreamId: string; userId: string } | null
  openDocIds?: string[]
}

export function trimToCharBudget<T extends { contentMarkdown: string }>(messages: T[], maxChars: number): T[] {
  if (messages.length <= 1) return messages

  let total = 0
  let kept = 0
  for (let i = messages.length - 1; i >= 0; i--) {
    const len = messages[i].contentMarkdown.length
    if (kept > 0 && total + len > maxChars) break
    total += len
    kept++
  }

  return kept >= messages.length ? messages : messages.slice(messages.length - kept)
}

export async function buildStreamContext(
  db: Querier,
  stream: Stream,
  options?: BuildStreamContextOptions
): Promise<StreamContext> {
  let temporal: TemporalContext | undefined
  if (options?.preferences) {
    temporal = buildTemporalContext(options.preferences, options.currentTime, options.deviceTimezone)
  } else if (options?.currentTime) {
    temporal = buildTemporalContext(
      {
        timezone: DEFAULT_USER_PREFERENCES.timezone,
        dateFormat: DEFAULT_USER_PREFERENCES.dateFormat,
        timeFormat: DEFAULT_USER_PREFERENCES.timeFormat,
      },
      options.currentTime,
      options.deviceTimezone
    )
  }

  const maxMessages = options?.maxMessages ?? DEFAULT_CONTEXT_WINDOW_MESSAGES

  let context: StreamContext
  switch (stream.type) {
    case StreamTypes.SCRATCHPAD:
      context = await buildScratchpadContext(db, stream, temporal, maxMessages)
      break

    case StreamTypes.CHANNEL:
      context = await buildChannelContext(db, stream, temporal, maxMessages, options?.currentTime)
      break

    case StreamTypes.THREAD:
      context = await buildThreadContext(db, stream, temporal, maxMessages)
      break

    case StreamTypes.DM:
      context = await buildDmContext(db, stream, temporal, maxMessages, options?.currentTime)
      break

    default:
      context = await buildScratchpadContext(db, stream, temporal, maxMessages)
  }

  if (options?.maxChars !== undefined) {
    const pinned = context.pinnedHistoryPrefix ?? 0
    const head = context.conversationHistory.slice(0, pinned)
    const trimmed = trimToCharBudget(context.conversationHistory.slice(pinned), options.maxChars)
    context.conversationHistory = pinned > 0 ? [...head, ...trimmed] : trimmed
  }

  if (options?.docScope) {
    context.docs = await listHostedDocs(
      db,
      stream.workspaceId,
      options.docScope.hostStreamId,
      options.docScope.userId,
      options.openDocIds
    )
  }

  if (options?.includeAttachments) {
    context.conversationHistory = await enrichMessagesWithAttachments(
      db,
      stream.workspaceId,
      context.conversationHistory,
      {
        triggerMessageId: options.triggerMessageId,
      }
    )
  }
  if (options?.includeLinkPreviews) {
    context.conversationHistory = await enrichMessagesWithLinkPreviews(
      db,
      stream.workspaceId,
      context.conversationHistory
    )
  }

  return context
}

type TemporalPreferenceFields = Pick<UserPreferences, "timezone" | "dateFormat" | "timeFormat">

function buildTemporalContext(
  preferences: TemporalPreferenceFields,
  currentTime?: Date,
  deviceTimezone?: string
): TemporalContext {
  const now = currentTime ?? new Date()
  const timezone = deviceTimezone ?? preferences.timezone

  return {
    currentTime: now.toISOString(),
    timezone,
    utcOffset: getUtcOffset(timezone, now),
    dateFormat: preferences.dateFormat,
    timeFormat: preferences.timeFormat,
  }
}

async function buildScratchpadContext(
  db: Querier,
  stream: Stream,
  temporal: TemporalContext | undefined,
  maxMessages: number
): Promise<StreamContext> {
  const messages = await MessageRepository.list(db, stream.workspaceId, stream.id, { limit: maxMessages })

  return {
    streamType: stream.type,
    streamInfo: {
      id: stream.id,
      name: stream.displayName,
      description: stream.description,
      slug: stream.slug,
    },
    conversationHistory: messages,
    temporal,
  }
}

async function buildChannelContext(
  db: Querier,
  stream: Stream,
  temporal: TemporalContext | undefined,
  maxMessages: number,
  currentTime?: Date
): Promise<StreamContext> {
  const [messages, members] = await Promise.all([
    MessageRepository.list(db, stream.workspaceId, stream.id, { limit: maxMessages }),
    StreamMemberRepository.list(db, stream.workspaceId, { streamId: stream.id }),
  ])

  const userIds = members.map((m) => m.memberId)
  const { participants, participantTimezones } = await resolveParticipantsWithTimezones(
    db,
    stream.workspaceId,
    userIds,
    temporal !== undefined,
    currentTime
  )

  return {
    streamType: stream.type,
    streamInfo: {
      id: stream.id,
      name: stream.displayName,
      description: stream.description,
      slug: stream.slug,
    },
    participants,
    conversationHistory: messages,
    temporal,
    participantTimezones,
  }
}

async function buildDmContext(
  db: Querier,
  stream: Stream,
  temporal: TemporalContext | undefined,
  maxMessages: number,
  currentTime?: Date
): Promise<StreamContext> {
  const [messages, members] = await Promise.all([
    MessageRepository.list(db, stream.workspaceId, stream.id, { limit: maxMessages }),
    StreamMemberRepository.list(db, stream.workspaceId, { streamId: stream.id }),
  ])

  const userIds = members.map((m) => m.memberId)
  const { participants, participantTimezones } = await resolveParticipantsWithTimezones(
    db,
    stream.workspaceId,
    userIds,
    temporal !== undefined,
    currentTime
  )

  return {
    streamType: stream.type,
    streamInfo: {
      id: stream.id,
      name: stream.displayName,
      description: stream.description,
      slug: stream.slug,
    },
    participants,
    conversationHistory: messages,
    temporal,
    participantTimezones,
  }
}

async function buildThreadContext(
  db: Querier,
  stream: Stream,
  temporal: TemporalContext | undefined,
  maxMessages: number
): Promise<StreamContext> {
  const messages = await MessageRepository.list(db, stream.workspaceId, stream.id, { limit: maxMessages })

  const threadPath = await buildThreadPath(db, stream)

  const parentMessage = await findThreadAnchorContext(db, stream)
  const conversationHistory = parentMessage ? [parentMessage, ...messages] : messages

  return {
    streamType: stream.type,
    streamInfo: {
      id: stream.id,
      name: stream.displayName,
      description: stream.description,
      slug: stream.slug,
    },
    conversationHistory,
    pinnedHistoryPrefix: parentMessage ? 1 : 0,
    threadContext: {
      depth: threadPath.length,
      path: threadPath,
    },
    temporal,
  }
}

async function buildThreadPath(db: Querier, stream: Stream): Promise<ThreadPathEntry[]> {
  const path: ThreadPathEntry[] = []
  let current: Stream | null = stream

  while (current) {
    let anchorMessage: AnchorMessage | null = null

    const message = await findThreadAnchorContext(db, current)
    if (message) {
      const authorName = await resolveAuthorName(db, current.workspaceId, message.authorId, message.authorType)
      anchorMessage = {
        id: message.id,
        streamId: message.streamId,
        content: truncateCodePoints(message.contentMarkdown, 200),
        authorName,
      }
    }

    path.unshift({
      streamId: current.id,
      displayName: current.displayName,
      anchorMessage,
    })

    if (current.parentStreamId) {
      current = await StreamRepository.findById(db, current.workspaceId, current.parentStreamId)
    } else {
      current = null
    }
  }

  return path
}

async function resolveParticipantsWithTimezones(
  db: Querier,
  workspaceId: string,
  userIds: string[],
  includeTimezones: boolean,
  currentTime?: Date
): Promise<{ participants: Participant[]; participantTimezones?: ParticipantTemporal[] }> {
  if (userIds.length === 0) {
    return { participants: [], participantTimezones: includeTimezones ? [] : undefined }
  }

  const members = await UserRepository.findByIds(db, workspaceId, userIds)

  const participants: Participant[] = members.map((member) => ({
    id: member.id,
    name: member.name,
  }))

  let participantTimezones: ParticipantTemporal[] | undefined
  if (includeTimezones) {
    const now = currentTime ?? new Date()
    participantTimezones = members.map((member) => {
      const timezone = member.timezone ?? "UTC"
      return {
        id: member.id,
        name: member.name,
        timezone,
        utcOffset: getUtcOffset(timezone, now),
      }
    })
  }

  return { participants, participantTimezones }
}

async function resolveAuthorName(
  db: Querier,
  workspaceId: string,
  authorId: string,
  authorType: AuthorType
): Promise<string> {
  if (authorType === "system") {
    return "Threa"
  }

  if (authorType === "user") {
    const member = await UserRepository.findById(db, workspaceId, authorId)
    return member?.name ?? "Unknown"
  }

  return "Assistant"
}

const FULL_EXTRACTION_USER_MESSAGES = 3

export interface EnrichAttachmentsOptions {
  triggerMessageId?: string
}

export async function enrichMessagesWithAttachments(
  db: Querier,
  workspaceId: string,
  messages: Message[],
  options?: EnrichAttachmentsOptions
): Promise<MessageWithAttachments[]> {
  const { triggerMessageId } = options ?? {}
  if (messages.length === 0) return []

  const messageIds = messages.map((m) => m.id)

  const attachmentsByMessage = await AttachmentRepository.findByMessageIds(db, workspaceId, messageIds)

  if (attachmentsByMessage.size === 0) {
    return messages
  }

  const allAttachmentIds: string[] = []
  for (const attachments of attachmentsByMessage.values()) {
    for (const a of attachments) {
      allAttachmentIds.push(a.id)
    }
  }

  const extractionsByAttachment = await AttachmentExtractionRepository.findByAttachmentIds(
    db,
    workspaceId,
    allAttachmentIds
  )
  for (const id of await AttachmentRepository.listFromEndedShare(db, workspaceId, allAttachmentIds)) {
    extractionsByAttachment.delete(id)
  }

  const triggerIdx = triggerMessageId ? messages.findIndex((m) => m.id === triggerMessageId) : -1

  const userMessageIndicesBeforeTrigger: number[] = []
  for (let i = triggerIdx - 1; i >= 0 && userMessageIndicesBeforeTrigger.length < FULL_EXTRACTION_USER_MESSAGES; i--) {
    if (messages[i].authorType === AuthorTypes.USER) {
      userMessageIndicesBeforeTrigger.push(i)
    }
  }

  const fullExtractionIndices = new Set<number>()
  if (triggerIdx >= 0) {
    for (let i = triggerIdx; i < messages.length; i++) {
      fullExtractionIndices.add(i)
    }
  }
  for (const idx of userMessageIndicesBeforeTrigger) {
    fullExtractionIndices.add(idx)
  }

  return messages.map((message, idx): MessageWithAttachments => {
    const attachments = attachmentsByMessage.get(message.id)
    if (!attachments || attachments.length === 0) {
      return message
    }

    const includeFullText = fullExtractionIndices.has(idx)

    const attachmentContexts: AttachmentContext[] = attachments.map((attachment) => {
      const extraction = extractionsByAttachment.get(attachment.id)

      const isLargePdf =
        extraction?.sourceType === ExtractionSourceTypes.PDF && extraction?.pdfMetadata?.sizeTier === PdfSizeTiers.LARGE

      const isLargeExcel =
        extraction?.sourceType === ExtractionSourceTypes.EXCEL &&
        extraction?.excelMetadata?.injectionStrategy === InjectionStrategies.SUMMARY

      return {
        id: attachment.id,
        filename: attachment.filename,
        mimeType: attachment.mimeType,
        extraction: extraction
          ? {
              contentType: extraction.contentType,
              summary: extraction.summary,
              fullText: includeFullText && !isLargePdf && !isLargeExcel ? extraction.fullText : null,
              structuredData: includeFullText ? extraction.structuredData : null,
              sourceType: extraction.sourceType,
              pdfMetadata: extraction.pdfMetadata
                ? {
                    totalPages: extraction.pdfMetadata.totalPages,
                    sizeTier: extraction.pdfMetadata.sizeTier,
                    sections: extraction.pdfMetadata.sections,
                  }
                : undefined,
              excelMetadata: extraction.excelMetadata
                ? {
                    totalSheets: extraction.excelMetadata.totalSheets,
                    totalRows: extraction.excelMetadata.totalRows,
                    totalCells: extraction.excelMetadata.totalCells,
                    sheets: extraction.excelMetadata.sheets,
                  }
                : undefined,
            }
          : null,
      }
    })

    return {
      ...message,
      attachments: attachmentContexts,
    }
  })
}
