import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import type { Pool } from "pg"
import { ActivityTypes, AuthorTypes, ContextIntents, ContextRefKinds, StreamTypes, Visibilities } from "@threahq/types"
import { setupTestDatabase, testMessageContent, withClient } from "./setup"
import { ActivityRepository } from "../../src/features/activity"
import {
  ContextBagRepository,
  ConversationSummaryRepository,
  StreamPersonaParticipantRepository,
} from "../../src/features/agents"
import { AttachmentReferenceRepository, VideoTranscodeJobRepository } from "../../src/features/attachments"
import { MessageConversationStateRepository } from "@threahq/memory"
import { BoardExclusionRepository } from "../../src/features/conversations"
import { MessageRepository } from "../../src/features/messaging"
import {
  ReadStateRepository,
  SparseReadRepository,
  StreamBriefRepository,
  StreamEventRepository,
  StreamMemberRepository,
  StreamPoliciesRepository,
  StreamRepository,
} from "../../src/features/streams"
import { UserPreferencesRepository } from "../../src/features/user-preferences"
import {
  agentConversationSummaryId,
  attachmentId,
  attachmentReferenceId,
  conversationId,
  eventId,
  messageId,
  personaId,
  streamBriefId,
  streamId,
  userId,
  videoTranscodeJobId,
  workspaceId,
} from "../../src/lib/id"

/**
 * Each statement below names a workspace-leading key in its ON CONFLICT
 * target. Postgres infers the arbiter at plan time, so a statement that runs
 * proves the target matches a real index; running it twice takes the conflict
 * path.
 */
describe("workspace-leading ON CONFLICT arbiters", () => {
  let pool: Pool

  beforeAll(async () => {
    pool = await setupTestDatabase()
  })

  afterAll(async () => {
    await pool.end()
  })

  test("should keep one member row when the same member is inserted twice", async () => {
    const ws = workspaceId()
    const stream = streamId()
    const member = userId()
    const other = userId()

    await StreamMemberRepository.insert(pool, ws, stream, member)
    await StreamMemberRepository.insert(pool, ws, stream, member)
    await StreamMemberRepository.insertMany(pool, ws, stream, [member, other])

    const rows = await pool.query<{ member_id: string }>(
      "SELECT member_id FROM stream_members WHERE workspace_id = $1 AND stream_id = $2 ORDER BY member_id",
      [ws, stream]
    )
    expect(rows.rows.map((row) => row.member_id)).toEqual([member, other].sort())
  })

  test("should hand out consecutive sequence ranges when a stream allocates twice", async () => {
    const ws = workspaceId()
    const stream = streamId()

    const first = await StreamEventRepository.allocateSequences(pool, ws, stream, {
      total: 2,
      broadcast: 1,
      messages: 0,
    })
    const second = await StreamEventRepository.allocateSequences(pool, ws, stream, {
      total: 3,
      broadcast: 2,
      messages: 0,
    })

    const rows = await pool.query<{ next_sequence: string; next_broadcast_sequence: string }>(
      "SELECT next_sequence, next_broadcast_sequence FROM stream_sequences WHERE workspace_id = $1 AND stream_id = $2",
      [ws, stream]
    )
    expect({ first, second, rows: rows.rows }).toEqual({
      first: { firstSequence: 1n, firstBroadcastSequence: 1n },
      second: { firstSequence: 3n, firstBroadcastSequence: 2n },
      rows: [{ next_sequence: "6", next_broadcast_sequence: "4" }],
    })
  })

  test("should keep the first brief when a second create loses the race", async () => {
    const ws = workspaceId()
    const stream = streamId()
    const author = userId()
    const insert = (id: string, content: string) =>
      StreamBriefRepository.insertFirstVersion(pool, {
        id,
        workspaceId: ws,
        streamId: stream,
        content,
        updatedByKind: AuthorTypes.USER,
        updatedById: author,
      })
    const firstId = streamBriefId()

    const first = await insert(firstId, "Goal: ship v2")
    const second = await insert(streamBriefId(), "Goal: ship v3")
    const stored = await StreamBriefRepository.findByStreamId(pool, ws, stream)

    expect({ first: first?.id, second, stored: { id: stored?.id, content: stored?.content } }).toEqual({
      first: firstId,
      second: null,
      stored: { id: firstId, content: "Goal: ship v2" },
    })
  })

  interface SharedIds {
    root: string
    anchor: string
    stream: string
    thread: string
    member: string
    persona: string
    message: string
    sentMessage: string
    attachment: string
    conversation: string
    refStreams: [string, string]
    events: [string, string]
  }

  const firstRow =
    (columns: string, table: string, by: "stream" | "message" | "attachment" | "conversation" = "stream") =>
    async (ws: string, ids: SharedIds) =>
      (await pool.query(`SELECT ${columns} FROM ${table} WHERE workspace_id = $1 AND ${by}_id = $2`, [ws, ids[by]]))
        .rows[0] ?? null

  const seedStream = (ws: string, ids: SharedIds) =>
    StreamRepository.insert(pool, { id: ids.stream, workspaceId: ws, type: StreamTypes.CHANNEL, createdBy: ids.member })

  // Writer 1 is self-authored, so its row lands already read: an arbiter that updates A's row changes its read_at.
  const activity = (ws: string, ids: SharedIds, writer: 0 | 1, activityType: string) => ({
    workspaceId: ws,
    activityType,
    streamId: ids.stream,
    messageId: ids.message,
    actorId: ids.persona,
    actorType: AuthorTypes.PERSONA,
    emoji: activityType === ActivityTypes.REACTION ? "👍" : null,
    isSelf: writer === 1,
  })

  const sharedKeyCases: Array<{
    name: string
    write: (ws: string, ids: SharedIds, writer: 0 | 1) => Promise<unknown>
    read: (ws: string, ids: SharedIds) => Promise<unknown>
    landsAs: (ws: string, ids: SharedIds) => unknown
  }> = [
    {
      name: "a thread anchor",
      landsAs: (ws, ids) => ({ workspaceId: ws, id: ids.thread }),
      write: (ws, ids) =>
        StreamRepository.insertThreadOrFind(pool, {
          id: ids.thread,
          workspaceId: ws,
          type: StreamTypes.THREAD,
          visibility: Visibilities.PRIVATE,
          parentStreamId: ids.root,
          parentAnchorId: ids.anchor,
          rootStreamId: ids.root,
          createdBy: userId(),
        }),
      read: async (ws, ids) => {
        const thread = await StreamRepository.findByAnchor(pool, ws, ids.root, ids.anchor)
        return thread && { workspaceId: thread.workspaceId, id: thread.id }
      },
    },
    {
      name: "a member through insert",
      landsAs: (ws, ids) => ({ workspace_id: ws, member_id: ids.member }),
      write: (ws, ids) => StreamMemberRepository.insert(pool, ws, ids.stream, ids.member),
      read: firstRow("workspace_id, member_id", "stream_members"),
    },
    {
      name: "a member through insertMany",
      landsAs: (ws, ids) => ({ workspace_id: ws, member_id: ids.member }),
      write: (ws, ids) => StreamMemberRepository.insertMany(pool, ws, ids.stream, [ids.member]),
      read: firstRow("workspace_id, member_id", "stream_members"),
    },
    {
      name: "a sequence counter",
      landsAs: (ws) => ({ workspace_id: ws, next_sequence: "4", next_broadcast_sequence: "2" }),
      write: (ws, ids, writer) =>
        StreamEventRepository.allocateSequences(pool, ws, ids.stream, { total: writer + 2, broadcast: 1, messages: 0 }),
      read: firstRow("workspace_id, next_sequence, next_broadcast_sequence", "stream_sequences"),
    },
    {
      name: "a tool policy",
      landsAs: () => ["workspace"],
      write: (ws, ids, writer) =>
        StreamPoliciesRepository.setToolPolicy(pool, ws, ids.stream, writer === 0 ? ["web"] : ["workspace"]),
      read: (ws, ids) =>
        StreamPoliciesRepository.getToolPolicy(pool, ws, {
          id: ids.stream,
          type: StreamTypes.SCRATCHPAD,
          rootStreamId: null,
        }),
    },
    {
      name: "a brief",
      landsAs: (ws) => expect.objectContaining({ workspaceId: ws, content: "Goal 1" }),
      write: (ws, ids, writer) =>
        StreamBriefRepository.insertFirstVersion(pool, {
          id: streamBriefId(),
          workspaceId: ws,
          streamId: ids.stream,
          content: `Goal ${writer}`,
          updatedByKind: AuthorTypes.USER,
          updatedById: userId(),
        }),
      read: (ws, ids) => StreamBriefRepository.findByStreamId(pool, ws, ids.stream),
    },
    {
      name: "a context bag",
      landsAs: (ws, ids) =>
        expect.objectContaining({
          workspaceId: ws,
          refs: [{ kind: ContextRefKinds.THREAD, streamId: ids.refStreams[1] }],
        }),
      write: (ws, ids, writer) =>
        ContextBagRepository.insert(pool, {
          workspaceId: ws,
          streamId: ids.stream,
          intent: ContextIntents.DISCUSS_THREAD,
          refs: [{ kind: ContextRefKinds.THREAD, streamId: ids.refStreams[writer] }],
          createdBy: userId(),
        }),
      read: (ws, ids) => ContextBagRepository.findByStream(pool, ws, ids.stream),
    },
    {
      name: "a conversation summary",
      landsAs: (ws) => expect.objectContaining({ workspaceId: ws, summary: "summary 1", lastSummarizedSequence: 2n }),
      write: (ws, ids, writer) =>
        ConversationSummaryRepository.upsert(pool, {
          id: agentConversationSummaryId(),
          workspaceId: ws,
          streamId: ids.stream,
          personaId: ids.persona,
          summary: `summary ${writer}`,
          lastSummarizedSequence: BigInt(writer + 1),
        }),
      read: (ws, ids) => ConversationSummaryRepository.findByStreamAndPersona(pool, ws, ids.stream, ids.persona),
    },
    {
      name: "a persona participation",
      landsAs: (ws, ids) => ({ workspace_id: ws, persona_id: ids.persona }),
      write: (ws, ids) =>
        withClient(pool, (client) =>
          StreamPersonaParticipantRepository.recordParticipation(client, ws, ids.stream, ids.persona)
        ),
      read: firstRow("workspace_id, persona_id", "stream_persona_participants"),
    },
    {
      name: "a client message id",
      landsAs: (_ws, ids) => ({ id: ids.sentMessage, contentMarkdown: "message 1" }),
      write: (ws, ids, writer) =>
        MessageRepository.insert(pool, {
          id: ids.sentMessage,
          workspaceId: ws,
          streamId: ids.stream,
          sequence: 1n,
          authorId: ids.member,
          authorType: AuthorTypes.USER,
          ...testMessageContent(`message ${writer}`),
          clientMessageId: ids.message,
        }),
      read: async (ws, ids) => {
        const message = await MessageRepository.findByClientMessageId(pool, ws, ids.stream, ids.message)
        return message && { id: message.id, contentMarkdown: message.contentMarkdown }
      },
    },
    {
      name: "a reaction",
      landsAs: (ws, ids) => ({ workspace_id: ws, user_id: ids.member, emoji: "👍" }),
      write: (ws, ids) => MessageRepository.addReaction(pool, ws, ids.message, "👍", ids.member),
      read: firstRow("workspace_id, user_id, emoji", "reactions", "message"),
    },
    {
      name: "a provisional conversation placement",
      landsAs: (ws) => expect.objectContaining({ workspaceId: ws, state: "settling", settledBy: null }),
      write: (ws, ids) =>
        MessageConversationStateRepository.insertSettling(pool, {
          messageId: ids.message,
          workspaceId: ws,
          streamId: ids.stream,
          conversationId: conversationId(),
        }),
      read: (ws, ids) => MessageConversationStateRepository.findByMessageId(pool, ws, ids.message),
    },
    {
      name: "a user conversation placement",
      landsAs: (ws) => expect.objectContaining({ workspaceId: ws, state: "settled", settledBy: "user" }),
      write: async (ws, ids) => {
        await MessageRepository.insert(pool, {
          id: ids.message,
          workspaceId: ws,
          streamId: ids.stream,
          sequence: 1n,
          authorId: ids.member,
          authorType: AuthorTypes.USER,
          ...testMessageContent("settled by hand"),
        })
        return MessageConversationStateRepository.settleForConversationTargets(
          pool,
          ws,
          [ids.message],
          conversationId(),
          "user"
        )
      },
      read: (ws, ids) => MessageConversationStateRepository.findByMessageId(pool, ws, ids.message),
    },
    {
      name: "an attachment reference",
      landsAs: (ws, ids) => ({ workspace_id: ws, message_id: ids.message }),
      write: (ws, ids) =>
        AttachmentReferenceRepository.insertMany(pool, [
          {
            id: attachmentReferenceId(),
            workspaceId: ws,
            attachmentId: ids.attachment,
            messageId: ids.message,
            streamId: ids.stream,
          },
        ]),
      read: firstRow("workspace_id, message_id", "attachment_references", "attachment"),
    },
    {
      name: "a video transcode job",
      landsAs: (ws) => ({ workspace_id: ws, status: "submitted", mediaconvert_job_id: "mc_1" }),
      write: async (ws, ids) => {
        const job = await VideoTranscodeJobRepository.upsert(pool, {
          id: videoTranscodeJobId(),
          workspaceId: ws,
          attachmentId: ids.attachment,
        })
        await VideoTranscodeJobRepository.updateSubmitted(pool, ws, job.id, "mc_1")
      },
      read: firstRow("workspace_id, status, mediaconvert_job_id", "video_transcode_jobs", "attachment"),
    },
    {
      name: "a read watermark through advance",
      landsAs: (ws, ids) => ({ workspace_id: ws, last_read_event_id: ids.events[1] }),
      write: async (ws, ids, writer) => {
        await seedStream(ws, ids)
        return ReadStateRepository.advance(pool, ws, ids.stream, ids.member, ids.events[writer], { holdInInbox: false })
      },
      read: firstRow("workspace_id, last_read_event_id", "stream_read_state"),
    },
    {
      name: "a read watermark through set",
      landsAs: (ws, ids) => ({ workspace_id: ws, last_read_event_id: ids.events[1] }),
      write: async (ws, ids, writer) => {
        await seedStream(ws, ids)
        return ReadStateRepository.set(pool, ws, ids.stream, ids.member, ids.events[writer])
      },
      read: firstRow("workspace_id, last_read_event_id", "stream_read_state"),
    },
    {
      name: "a read watermark through batchAdvance",
      landsAs: (ws, ids) => ({ workspace_id: ws, last_read_event_id: ids.events[1] }),
      write: async (ws, ids, writer) => {
        await seedStream(ws, ids)
        return ReadStateRepository.batchAdvance(pool, ws, ids.member, new Map([[ids.stream, ids.events[writer]]]))
      },
      read: firstRow("workspace_id, last_read_event_id", "stream_read_state"),
    },
    {
      name: "a read watermark through ensureForUpdate",
      landsAs: (ws) => ({ workspace_id: ws, last_read_event_id: null }),
      write: async (ws, ids) => {
        await seedStream(ws, ids)
        return ReadStateRepository.ensureForUpdate(pool, ws, ids.stream, ids.member)
      },
      read: firstRow("workspace_id, last_read_event_id", "stream_read_state"),
    },
    {
      name: "a read watermark through ensureBatchForUpdate",
      landsAs: (ws) => ({ workspace_id: ws, last_read_event_id: null }),
      write: async (ws, ids) => {
        await seedStream(ws, ids)
        return ReadStateRepository.ensureBatchForUpdate(pool, ws, ids.member, [ids.stream])
      },
      read: firstRow("workspace_id, last_read_event_id", "stream_read_state"),
    },
    {
      name: "a read watermark through setForUsers",
      landsAs: (ws, ids) => ({ workspace_id: ws, last_read_event_id: ids.events[1] }),
      write: async (ws, ids, writer) => {
        await seedStream(ws, ids)
        return ReadStateRepository.setForUsers(pool, ws, ids.stream, [ids.member], ids.events[writer])
      },
      read: firstRow("workspace_id, last_read_event_id", "stream_read_state"),
    },
    {
      name: "a sparse message read",
      landsAs: (ws, ids) => ({ workspace_id: ws, event_id: ids.events[0] }),
      write: async (ws, ids) => {
        await pool.query(
          `INSERT INTO stream_events (id, workspace_id, stream_id, sequence, event_type, payload)
           VALUES ($1, $2, $3, 1, 'message_created', $4)`,
          [ids.events[0], ws, ids.stream, JSON.stringify({ messageId: ids.message })]
        )
        return SparseReadRepository.insertReads(pool, {
          workspaceId: ws,
          streamId: ids.stream,
          memberId: ids.member,
          messageIds: [ids.message],
        })
      },
      read: firstRow("workspace_id, event_id", "stream_member_message_reads"),
    },
    {
      name: "a hidden board conversation",
      landsAs: (ws, ids) => ({ workspace_id: ws, conversation_id: ids.conversation, hidden_at: expect.any(Date) }),
      write: (ws, ids) =>
        BoardExclusionRepository.hideConversation(pool, {
          workspaceId: ws,
          conversationId: ids.conversation,
          userId: ids.member,
        }),
      read: firstRow("workspace_id, conversation_id, hidden_at", "board_hidden_conversations", "conversation"),
    },
    {
      name: "a muted board stream",
      landsAs: (ws, ids) => ({ workspace_id: ws, user_id: ids.member }),
      write: (ws, ids) =>
        BoardExclusionRepository.muteStream(pool, { workspaceId: ws, streamId: ids.stream, userId: ids.member }),
      read: firstRow("workspace_id, user_id", "board_muted_streams"),
    },
    {
      name: "a reaction activity through insert",
      landsAs: (ws) => ({ workspace_id: ws, activity_type: ActivityTypes.REACTION, read_at: expect.any(Date) }),
      write: (ws, ids, writer) =>
        ActivityRepository.insert(pool, { ...activity(ws, ids, writer, ActivityTypes.REACTION), userId: ids.member }),
      read: firstRow("workspace_id, activity_type, read_at", "user_activity", "message"),
    },
    {
      name: "a reaction activity through insertBatch",
      landsAs: (ws) => ({ workspace_id: ws, activity_type: ActivityTypes.REACTION, read_at: expect.any(Date) }),
      write: (ws, ids, writer) =>
        ActivityRepository.insertBatch(pool, {
          ...activity(ws, ids, writer, ActivityTypes.REACTION),
          userIds: [ids.member],
        }),
      read: firstRow("workspace_id, activity_type, read_at", "user_activity", "message"),
    },
    {
      name: "a mention activity through insert",
      landsAs: (ws) => ({ workspace_id: ws, activity_type: ActivityTypes.MENTION, read_at: expect.any(Date) }),
      write: (ws, ids, writer) =>
        ActivityRepository.insert(pool, { ...activity(ws, ids, writer, ActivityTypes.MENTION), userId: ids.member }),
      read: firstRow("workspace_id, activity_type, read_at", "user_activity", "message"),
    },
    {
      name: "a mention activity through insertBatch",
      landsAs: (ws) => ({ workspace_id: ws, activity_type: ActivityTypes.MENTION, read_at: expect.any(Date) }),
      write: (ws, ids, writer) =>
        ActivityRepository.insertBatch(pool, {
          ...activity(ws, ids, writer, ActivityTypes.MENTION),
          userIds: [ids.member],
        }),
      read: firstRow("workspace_id, activity_type, read_at", "user_activity", "message"),
    },
    {
      name: "a preference override through setOverride",
      landsAs: () => ({ key: "theme", value: "theme 1" }),
      write: (ws, ids, writer) =>
        UserPreferencesRepository.setOverride(pool, ws, ids.member, "theme", `theme ${writer}`),
      read: (ws, ids) => UserPreferencesRepository.findOverride(pool, ws, ids.member, "theme"),
    },
    {
      name: "a preference override through bulkSetOverrides",
      landsAs: () => ({ key: "theme", value: "theme 1" }),
      write: (ws, ids, writer) =>
        UserPreferencesRepository.bulkSetOverrides(pool, ws, ids.member, [{ key: "theme", value: `theme ${writer}` }]),
      read: (ws, ids) => UserPreferencesRepository.findOverride(pool, ws, ids.member, "theme"),
    },
  ]

  // Workspace B writes ids workspace A already holds: B's row lands beside A's, and A's row is unchanged.
  for (const { name, write, read, landsAs } of sharedKeyCases) {
    test(`should land workspace B's own row and leave workspace A's untouched when B writes ${name} for the same ids`, async () => {
      const wsA = workspaceId()
      const wsB = workspaceId()
      const ids: SharedIds = {
        root: streamId(),
        anchor: messageId(),
        stream: streamId(),
        thread: streamId(),
        member: userId(),
        persona: personaId(),
        message: messageId(),
        sentMessage: messageId(),
        attachment: attachmentId(),
        conversation: conversationId(),
        refStreams: [streamId(), streamId()],
        events: [eventId(), eventId()],
      }

      await write(wsA, ids, 0)
      const seededA = await read(wsA, ids)
      await write(wsB, ids, 1)

      expect({ seededA: seededA !== null, a: await read(wsA, ids), b: await read(wsB, ids) }).toEqual({
        seededA: true,
        a: seededA,
        b: landsAs(wsB, ids),
      })
    })
  }
})
