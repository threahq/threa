import { MemoRepository, MemoService, type ConversationClassification, unpinnedResidency } from "@threahq/memory"
import { DisabledAnalyticsReporter } from "@threahq/backend-common"
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import type { Pool } from "pg"
import { AgentStepTypes, MemoryModes, type StreamType, type Visibility, AgentSessionStatuses } from "@threahq/types"
import { AgentSessionRepository, ReflectiveCaptureService } from "../../src/features/agents"
import { MessageRepository } from "../../src/features/messaging"
import { StreamRepository } from "../../src/features/streams"
import { WorkspaceRepository } from "../../src/features/workspaces"
import { memoId, messageId, personaId, sessionId, stepId, streamId, userId, workspaceId } from "../../src/lib/id"
import { addTestMember, setupTestDatabase, testMessageContent, withTransaction } from "./setup"
import { createThreaMemoryHost } from "../../src/features/memos"

const memoryHost = createThreaMemoryHost({ residency: unpinnedResidency })

const worthy: ConversationClassification = {
  isKnowledgeWorthy: true,
  shouldReviseExisting: false,
  revisionReason: null,
  confidence: 0.9,
}

let embedCalls = 0
function nextEmbedding(): number[] {
  const axis = embedCalls++
  return Array.from({ length: 1536 }, (_, i) => (i === axis ? 1 : 0))
}

describe("reflective capture: research sources", () => {
  let pool: Pool
  let testWorkspaceId: string
  let testUserId: string

  function captureService({
    cites = [],
    duringInference = async () => {},
  }: { cites?: string[]; duringInference?: () => Promise<void> } = {}): ReflectiveCaptureService {
    const memoService = new MemoService({
      host: memoryHost,
      analyticsReporter: new DisabledAnalyticsReporter(),
      pool,
      classifier: {
        classifyConversation: async () => worthy,
      },
      memorizer: {
        memorizeConversation: async () => {
          await duringInference()
          return {
            memos: [
              {
                title: "Deploys go through the release channel",
                abstract: "Production deploys are announced in the release channel first.",
                keyPoints: [],
                sourceMessageIds: [],
                knowledgeType: "learning",
                tags: [],
                supersedesMemoIds: cites,
              },
            ],
            retiresMemoIds: cites,
          }
        },
      } as never,
      embeddingService: { embedBatch: async (texts: string[]) => texts.map(() => nextEmbedding()) } as never,
      messageFormatter: { formatMessages: async () => "" } as never,
    })
    return new ReflectiveCaptureService({ pool, memoService })
  }

  async function seedStream(
    params: { type: StreamType; visibility: Visibility } | { threadOf: string; anchorId: string }
  ): Promise<string> {
    const id = streamId()
    await StreamRepository.insert(pool, {
      id,
      workspaceId: testWorkspaceId,
      memoryMode: MemoryModes.AUTO,
      createdBy: testUserId,
      ...("threadOf" in params
        ? {
            type: "thread",
            visibility: "private",
            parentStreamId: params.threadOf,
            rootStreamId: params.threadOf,
            parentAnchorId: params.anchorId,
          }
        : params),
    })
    return id
  }

  async function seedMessage(stream: string): Promise<string> {
    const id = messageId()
    await MessageRepository.insert(pool, {
      workspaceId: testWorkspaceId,
      id,
      streamId: stream,
      sequence: BigInt(Date.now()),
      authorId: testUserId,
      authorType: "user",
      ...testMessageContent("where do production deploys get announced?"),
    })
    return id
  }

  /** A completed session in `stream` whose one research turn cited `cited` messages. */
  async function seedSession(
    stream: string,
    triggerMessageId: string,
    cited: { streamId: string; messageId: string }[],
    audienceBrowses?: boolean
  ): Promise<string> {
    const id = sessionId()
    await AgentSessionRepository.insert(pool, {
      workspaceId: testWorkspaceId,
      id,
      streamId: stream,
      personaId: personaId(),
      triggerMessageId,
      status: AgentSessionStatuses.COMPLETED,
    })
    await AgentSessionRepository.upsertStep(pool, testWorkspaceId, {
      id: stepId(),
      sessionId: id,
      stepNumber: 0,
      stepType: AgentStepTypes.TURN_DIGEST,
      content: {
        findings: "Deploys are announced in the release channel before they ship.",
        toolsCalled: ["search_messages"],
        sources: cited.map((c) => ({ type: "workspace_message", title: "cited", ...c })),
        sourceStreamIds: [...new Set(cited.map((c) => c.streamId))],
        ...(audienceBrowses === undefined ? {} : { audienceBrowses }),
      },
      startedAt: new Date(),
    })
    return id
  }

  async function capturedMemos(session: string) {
    const { rows } = await pool.query(`SELECT scope, source_message_ids FROM memos WHERE source_session_id = $1`, [
      session,
    ])
    return rows.map((row) => ({ scope: row.scope, sourceMessageIds: row.source_message_ids }))
  }

  async function requiresBrowseOf(session: string) {
    const { rows } = await pool.query(`SELECT id FROM memos WHERE source_session_id = $1`, [session])
    const memos = await Promise.all(rows.map((row) => MemoRepository.findById(pool, testWorkspaceId, row.id)))
    return memos.map((memo) => memo?.requiresBrowse)
  }

  beforeAll(async () => {
    pool = await setupTestDatabase()
    testWorkspaceId = workspaceId()
    const workosUserId = userId()
    await withTransaction(pool, async (client) => {
      await WorkspaceRepository.insert(client, {
        id: testWorkspaceId,
        name: "Reflective Capture Sources",
        slug: `reflective-capture-sources-${testWorkspaceId}`,
        createdBy: workosUserId,
      })
      testUserId = (await addTestMember(client, testWorkspaceId, workosUserId)).id
    })
  })

  afterAll(async () => {
    await pool.end()
  })

  test("a channel session whose research cites another channel captures, sourced only from its own root", async () => {
    const channel = await seedStream({ type: "channel", visibility: "public" })
    const other = await seedStream({ type: "channel", visibility: "private" })
    const trigger = await seedMessage(channel)
    const session = await seedSession(channel, trigger, [{ streamId: other, messageId: await seedMessage(other) }])

    await captureService().capture({ workspaceId: testWorkspaceId, sessionId: session })

    expect(await capturedMemos(session)).toEqual([{ scope: "workspace", sourceMessageIds: [trigger] }])
  })

  test("a private scratchpad session whose research cites a channel still captures into its owner's tier", async () => {
    const scratchpad = await seedStream({ type: "scratchpad", visibility: "private" })
    const channel = await seedStream({ type: "channel", visibility: "private" })
    const trigger = await seedMessage(scratchpad)
    const session = await seedSession(scratchpad, trigger, [
      { streamId: channel, messageId: await seedMessage(channel) },
    ])

    await captureService().capture({ workspaceId: testWorkspaceId, sessionId: session })

    expect(await capturedMemos(session)).toEqual([{ scope: "user", sourceMessageIds: [trigger] }])
  })

  test("should store requiresBrowse from the turn digest's audience when capturing, absent counting as browsing", async () => {
    const channel = await seedStream({ type: "channel", visibility: "public" })
    const unrestricted = await seedSession(channel, await seedMessage(channel), [], true)
    const restricted = await seedSession(channel, await seedMessage(channel), [], false)
    const legacy = await seedSession(channel, await seedMessage(channel), [])

    for (const session of [unrestricted, restricted, legacy]) {
      await captureService().capture({ workspaceId: testWorkspaceId, sessionId: session })
    }

    expect({
      browses: await requiresBrowseOf(unrestricted),
      cannotBrowse: await requiresBrowseOf(restricted),
      absent: await requiresBrowseOf(legacy),
    }).toEqual({ browses: [true], cannotBrowse: [false], absent: [true] })
  })

  test("should leave memos the memorizer cites as superseded or retired active when capturing a reflection", async () => {
    const channel = await seedStream({ type: "channel", visibility: "public" })
    const existingSource = await seedMessage(channel)
    const existing = memoId()
    await MemoRepository.insert(pool, {
      id: existing,
      workspaceId: testWorkspaceId,
      memoType: "message",
      sourceMessageId: existingSource,
      title: "Deploys are announced in the ops channel",
      abstract: "Production deploys are announced in the ops channel.",
      sourceMessageIds: [existingSource],
      participantIds: [],
      knowledgeType: "learning",
      tags: [],
    })
    const trigger = await seedMessage(channel)
    const session = await seedSession(channel, trigger, [])

    await captureService({ cites: [existing] }).capture({ workspaceId: testWorkspaceId, sessionId: session })

    expect({
      existing: (await MemoRepository.findById(pool, testWorkspaceId, existing))?.status,
      captured: await capturedMemos(session),
    }).toEqual({ existing: "active", captured: [{ scope: "workspace", sourceMessageIds: [trigger] }] })
  })

  test("should capture nothing when memory is switched off while the reflective model calls run", async () => {
    const channel = await seedStream({ type: "channel", visibility: "public" })
    const session = await seedSession(channel, await seedMessage(channel), [])

    await captureService({
      duringInference: async () => {
        await pool.query("UPDATE streams SET memory_mode = $1 WHERE id = $2", [MemoryModes.OFF, channel])
      },
    }).capture({ workspaceId: testWorkspaceId, sessionId: session })

    expect(await capturedMemos(session)).toEqual([])
  })
})
