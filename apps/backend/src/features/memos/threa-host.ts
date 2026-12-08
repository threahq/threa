import type { PoolClient } from "pg"
import { sql } from "../../db"
import { logger } from "../../lib/logger"
import { OutboxRepository } from "../../lib/outbox"
import { eventId, streamContextItemId } from "../../lib/id"
import {
  AuthorTypes,
  LinkPreviewStatuses,
  StreamReadOnlyReasons,
  THREAD_ANCHORABLE_EVENT_TYPES,
  type MemosCapturedEventPayload,
  type SubagentCreatedEventPayload,
} from "@threahq/types"
import type { AIResidencyPolicy } from "@threahq/agent-runtime"
import type {
  ActorDirectory,
  CapturedMemo,
  CaptureTimeline,
  ContextEnrichment,
  MemoryHost,
  PartnerView,
  StreamGate,
  WriteAuthority,
} from "@threahq/memory"
import { AgentSessionRepository, PersonaRepository } from "../agents"
import { AttachmentRepository, awaitAttachmentProcessing } from "../attachments"
import { E2eStreamsRepository } from "../e2e-streams"
import { announceRetiredSuggestions, suggestCapturedActionItems, syncEditedSuggestions } from "../saved-suggestions"
import {
  awaitLinkPreviewProcessing,
  enrichMessagesWithLinkPreviews,
  LinkPreviewRepository,
  type LinkPreview,
} from "../link-previews"
import { MessageRepository, type Message } from "../messaging"
import { StreamContextRepository, contextSnippet, type NewStreamContextItem } from "../stream-context"
import { findSharedTree, viewAsPartner } from "../stream-connections"
import {
  assertStreamWritable,
  createStreamReadOnlyError,
  StreamEventRepository,
  StreamRepository,
  streamAccess,
} from "../streams"
import { WorkspaceSettingsRepository } from "../workspace-settings"
import { UserRepository } from "../workspaces"
import { publishMemoCardUpdates } from "./embed-summaries"
import { threaSqlExtensions } from "./threa-memory-queries"

export const threaStreamGate: StreamGate = {
  isSealed: (db, workspaceId, streamId) => E2eStreamsRepository.isE2eStream(db, workspaceId, streamId),
  isMirror: (db, workspaceId, streamId) => StreamRepository.isSharedCopy(db, workspaceId, streamId),
  sealedStreamSql: (workspaceId, streamIdColumn) =>
    sql`EXISTS (SELECT 1 FROM e2e_streams e WHERE e.stream_id = ${sql.raw(streamIdColumn)} AND e.workspace_id = ${workspaceId})`,
  filterSealed: (db, workspaceId, streamIds) => E2eStreamsRepository.filterE2eStreamIds(db, workspaceId, streamIds),
}

const threaPartnerView: PartnerView = { findSharedTree, viewMessages: viewAsPartner }

export const threaContextEnrichment: ContextEnrichment = {
  async messageAttachmentIds(db, workspaceId, messageId) {
    return (await AttachmentRepository.findByMessageId(db, workspaceId, messageId)).map((a) => a.id)
  },

  async loadMessageContext(pool, { workspaceId, messageIds, awaitMessage, awaitAttachmentIds, shared }) {
    // A shared channel's partner sees no previews; the host fetched them, some with its own integrations.
    const linkPreviewProcessing = shared ? null : awaitLinkPreviewProcessing(pool, workspaceId, [awaitMessage])
    if (awaitAttachmentIds.length > 0) {
      logger.debug(
        { messageId: awaitMessage.id, attachmentCount: awaitAttachmentIds.length },
        "Boundary extraction awaiting attachment processing for new message"
      )
      const awaitResult = await awaitAttachmentProcessing(pool, workspaceId, awaitAttachmentIds)
      if (!awaitResult.allCompleted) {
        // Classify with whatever extractions exist; don't block forever.
        logger.warn(
          {
            messageId: awaitMessage.id,
            completedCount: awaitResult.completedIds.length,
            failedCount: awaitResult.failedOrTimedOutIds.length,
          },
          "Boundary extraction proceeding without all attachments processed"
        )
      }
    }

    await linkPreviewProcessing

    const [attachments, previewRowsByMessage] = await Promise.all([
      AttachmentRepository.findByMessageIdsWithExtractions(pool, workspaceId, messageIds),
      shared ? new Map<string, LinkPreview[]>() : LinkPreviewRepository.findByMessageIds(pool, workspaceId, messageIds),
    ])
    const linkPreviews = new Map(
      [...previewRowsByMessage].map(([targetMessageId, previews]) => [
        targetMessageId,
        previews.filter((preview) => preview.status === LinkPreviewStatuses.COMPLETED),
      ])
    )
    return { attachments, linkPreviews }
  },

  async extraThreadAnchorIds(db, workspaceId, streamId, { afterSequence, beforeSequence }) {
    const cardAnchorTypes = THREAD_ANCHORABLE_EVENT_TYPES.filter((t) => t !== "message_created")
    return (
      await StreamEventRepository.list(db, workspaceId, streamId, {
        types: cardAnchorTypes,
        afterSequence,
        beforeSequence,
      })
    ).map((e) => e.id)
  },

  /** Read off the card's payload: the subagent run row does not store the source conversation. */
  async cardAnchorParentConversationId(db, workspaceId, anchorId) {
    const anchor = await StreamEventRepository.findById(db, workspaceId, anchorId)
    if (anchor?.eventType !== "subagent:created") return undefined
    return (anchor.payload as SubagentCreatedEventPayload).sourceConversationId ?? undefined
  },

  async memoLanguage(db, workspaceId) {
    const overrides = await WorkspaceSettingsRepository.findOverrides(db, workspaceId)
    const value = overrides.find((o) => o.key === "memoLanguage")?.value
    return typeof value === "string" ? value : null
  },

  enrichWithLinkPreviews: enrichMessagesWithLinkPreviews,
}

export const threaActorDirectory: ActorDirectory = {
  async displayNames(db, workspaceId, actors) {
    const userIds = new Set<string>()
    const personaIds = new Set<string>()

    for (const actor of actors) {
      if (actor.kind === AuthorTypes.USER) {
        userIds.add(actor.id)
      } else {
        personaIds.add(actor.id)
      }
    }

    const [users, personas] = await Promise.all([
      UserRepository.findByIds(db, workspaceId, [...userIds]),
      PersonaRepository.findByIds(db, workspaceId, [...personaIds]),
    ])

    const nameById = new Map<string, string>()
    for (const u of users) nameById.set(u.id, u.name)
    for (const p of personas) nameById.set(p.id, p.name)

    return nameById
  },

  async sessionProvenance(db, workspaceId, sessionId) {
    const session = await AgentSessionRepository.findById(db, workspaceId, sessionId)
    if (!session) return null
    const [persona] = await PersonaRepository.findByIds(db, workspaceId, [session.personaId])
    if (!persona) return null
    return { personaId: persona.id, personaName: persona.name, streamId: session.streamId }
  },
}

/**
 * Shows captured memos in the stream they came from (INV-69): each memo's "in
 * this stream" landmark, then one broadcast `memos:captured` event per
 * conversation, all in the caller's transaction (INV-7). An owned action item
 * also becomes a suggestion for its owner in the same transaction, which
 * follows the memo's edits and tells its owner when the memo retires.
 */
export const threaCaptureTimeline: CaptureTimeline = {
  async recordCaptured(client, { workspaceId, streamId, memos }) {
    if (memos.length === 0) return
    await indexCapturedMemos(client, workspaceId, streamId, memos)
    await suggestCapturedActionItems(client, { workspaceId, streamId, memos })
    const byConversation = new Map<string | null, CapturedMemo[]>()
    for (const memo of memos) {
      const group = byConversation.get(memo.conversationId) ?? []
      group.push(memo)
      byConversation.set(memo.conversationId, group)
    }
    const events = await StreamEventRepository.insertMany(
      client,
      Array.from(byConversation, ([conversationId, group]) => ({
        id: eventId(),
        workspaceId,
        streamId,
        eventType: "memos:captured" as const,
        payload: {
          ...(conversationId ? { conversationId } : {}),
          memos: group.map((memo) => ({
            memoId: memo.memoId,
            title: memo.title,
            knowledgeType: memo.knowledgeType,
            sourceMessageIds: memo.sourceMessageIds,
          })),
        } satisfies MemosCapturedEventPayload,
        actorType: AuthorTypes.SYSTEM,
      }))
    )
    await OutboxRepository.insertMany(
      client,
      events.map((event) => ({
        eventType: "stream:memos_captured" as const,
        payload: { workspaceId, streamId, event },
      }))
    )
  },

  async recordEdited(client, params) {
    await publishMemoCardUpdates(client, params.workspaceId, params.memoIds)
    await syncEditedSuggestions(client, params)
  },

  recordRetired: announceRetiredSuggestions,
}

/**
 * "In this stream" projection rows for freshly captured memos. The landmark
 * sits at the LATEST source message's `created_at`, not the capture time —
 * extraction is debounced, so capture time lands minutes late. Sealed streams
 * are never indexed.
 */
async function indexCapturedMemos(
  client: PoolClient,
  workspaceId: string,
  streamId: string,
  memos: CapturedMemo[]
): Promise<void> {
  if (memos.length === 0) return
  const stream = await StreamRepository.findById(client, workspaceId, streamId)
  if (!stream) {
    logger.warn({ workspaceId, streamId }, "Memo capture: stream row missing, skipping context landmarks")
    return
  }
  if (stream.e2eEnabled === true) return

  // Landmarks are filed on the top-level stream, never on a thread: save_memo
  // and reflective capture bind to the session's stream, which can be a
  // thread, and the identity index includes stream_id — filing the same memo
  // on both a thread and its root would surface it twice.
  const targetStreamId = stream.rootStreamId ?? stream.id

  const allSourceIds = [...new Set(memos.flatMap((memo) => memo.sourceMessageIds))]
  const sourceMessages = await MessageRepository.findByIds(client, workspaceId, allSourceIds)

  const rows: NewStreamContextItem[] = []
  for (const memo of memos) {
    const resolved = memo.sourceMessageIds
      .map((id) => sourceMessages.get(id))
      .filter((message): message is Message => message !== undefined)
    if (resolved.length === 0) {
      logger.warn({ memoId: memo.memoId, workspaceId, streamId }, "Memo has no resolvable source message — not indexed")
      continue
    }
    const latest = resolved.reduce((a, b) => (b.createdAt > a.createdAt ? b : a))
    rows.push({
      id: streamContextItemId(),
      workspaceId,
      streamId: targetStreamId,
      rootStreamId: targetStreamId,
      category: "memo",
      refKind: "memo",
      refId: memo.memoId,
      groupKey: memo.memoId,
      // First SURVIVING source, not first cited: a landmark anchored on a
      // deleted message would be unreachable, and the backfill anchors the
      // same way — the two must agree or they write different identity keys.
      sourceMessageId: resolved[0]!.id,
      authorId: latest.authorId,
      occurredAt: latest.createdAt,
      sequence: latest.sequence,
      snippet: contextSnippet(memo.title),
      detail: { title: memo.title, knowledgeType: memo.knowledgeType },
    })
  }
  await StreamContextRepository.insertMany(client, rows)
}

const threaWriteAuthority: WriteAuthority = {
  async assertWritable(tx, params) {
    await assertStreamWritable(tx, params)
  },
  readOnlyCopyError: () => createStreamReadOnlyError(StreamReadOnlyReasons.SHARED_COPY),
}

export function createThreaMemoryHost(deps: { residency: AIResidencyPolicy }): MemoryHost {
  return {
    access: streamAccess,
    streams: threaStreamGate,
    partner: threaPartnerView,
    context: threaContextEnrichment,
    actors: threaActorDirectory,
    captures: threaCaptureTimeline,
    sql: threaSqlExtensions,
    writes: threaWriteAuthority,
    residency: deps.residency,
  }
}
