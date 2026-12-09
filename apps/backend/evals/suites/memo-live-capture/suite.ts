import { MEMO_MEMORIZER_MODEL_ID, MEMO_TEMPERATURES, MemoRepository, type Memo } from "@threahq/memory"
import { MemoStatuses, StreamTypes } from "@threahq/types"
import { ulid } from "ulid"
import { threaMemoryQueries } from "../../../src/features/memos"
import { StreamMemberRepository, StreamRepository } from "../../../src/features/streams"
import { UserRepository } from "../../../src/features/workspaces"
import { streamId as generateStreamId } from "../../../src/lib/id"
import {
  createCaptureMemoService,
  drainCapture,
  growConversation,
  postMessages,
  recordConversation,
} from "../../fixtures/capture"
import { createAdditionalUser } from "../../fixtures/workspace"
import type { EvalContext, EvalSuite } from "../../framework/types"
import { cases } from "./cases"
import { liveCaptureEvaluators, liveCaptureRunEvaluator } from "./evaluators"
import type {
  CaptureStep,
  CapturedMemo,
  LiveCaptureExpected,
  LiveCaptureInput,
  LiveCaptureOutput,
  LiveMessage,
  Speaker,
} from "./types"

const DAY_MS = 24 * 60 * 60 * 1000
const STREAM_MEMO_LIMIT = 500

const speakersByWorkspace = new Map<string, Record<Speaker, string>>()

async function createSpeakers(ctx: EvalContext): Promise<void> {
  await UserRepository.update(ctx.pool, ctx.workspaceId, ctx.userId, { name: "Maja Holm" })
  const { userId: theo } = await createAdditionalUser(ctx.pool, ctx.workspaceId, { name: "Theo Strand" })
  speakersByWorkspace.set(ctx.workspaceId, { maja: ctx.userId, theo })
}

async function insertCaseStream(ctx: EvalContext, channel: string, speakers: Record<Speaker, string>) {
  const id = generateStreamId()
  await StreamRepository.insert(ctx.pool, {
    id,
    workspaceId: ctx.workspaceId,
    type: StreamTypes.CHANNEL,
    displayName: channel,
    slug: `${channel}-${ulid().toLowerCase().slice(-8)}`,
    visibility: "public",
    companionMode: "off",
    createdBy: ctx.userId,
  })
  for (const memberId of Object.values(speakers)) {
    await StreamMemberRepository.insert(ctx.pool, ctx.workspaceId, id, memberId)
  }
  return id
}

function toCaptured(memo: Memo): CapturedMemo {
  return {
    id: memo.id,
    title: memo.title,
    abstract: memo.abstract,
    keyPoints: memo.keyPoints,
    knowledgeType: memo.knowledgeType,
    sourceConversationId: memo.sourceConversationId,
    status: memo.status,
  }
}

async function streamMemos(ctx: EvalContext, streamId: string): Promise<CapturedMemo[]> {
  const memos = await MemoRepository.findByStream(ctx.pool, threaMemoryQueries, ctx.workspaceId, streamId, {
    scopeUserId: null,
    audiences: [],
    limit: STREAM_MEMO_LIMIT,
  })
  return memos.map(toCaptured)
}

const activeOf = (memos: CapturedMemo[]) => memos.filter((memo) => memo.status === MemoStatuses.ACTIVE)

function diffStep(step: number, before: CapturedMemo[], after: CapturedMemo[], uncaptured: number): CaptureStep {
  const seen = new Set(before.map((memo) => memo.id))
  const activeAfter = new Set(activeOf(after).map((memo) => memo.id))
  return {
    step,
    active: activeOf(after),
    created: after.filter((memo) => !seen.has(memo.id)).map((memo) => memo.id),
    retired: activeOf(before)
      .filter((memo) => !activeAfter.has(memo.id))
      .map((memo) => memo.id),
    uncaptured,
  }
}

async function runLiveCapture(input: LiveCaptureInput, ctx: EvalContext): Promise<LiveCaptureOutput> {
  const speakers = speakersByWorkspace.get(ctx.workspaceId)
  if (!speakers) throw new Error("memo-live-capture setup did not run for this workspace")
  const authorOf = (message: LiveMessage) => speakers[message.author]
  const streamId = await insertCaseStream(ctx, input.channel, speakers)
  const memoService = createCaptureMemoService(ctx)

  const seedConversationIds: string[] = []
  let seedUncaptured = 0
  for (const seed of [...input.seeds].sort((a, b) => b.daysAgo - a.daysAgo)) {
    const startedAt = Date.now() - seed.daysAgo * DAY_MS
    const messageIds = await postMessages(
      ctx,
      streamId,
      seed.messages.map((message, index) => ({
        authorId: authorOf(message),
        content: message.content,
        createdAt: new Date(startedAt + index * 60_000),
      }))
    )
    const participantIds = [...new Set(seed.messages.map(authorOf))]
    seedConversationIds.push(await recordConversation(ctx, streamId, messageIds, participantIds))
    seedUncaptured += await drainCapture(ctx, memoService, streamId)
  }

  let memos = await streamMemos(ctx, streamId)
  const seededActive = activeOf(memos)
  let liveConversationId: string | null = null
  const steps: CaptureStep[] = []
  for (const [index, messages] of input.steps.entries()) {
    ctx.signal.throwIfAborted()
    const grown = await growConversation(
      ctx,
      memoService,
      streamId,
      liveConversationId,
      messages.map((message) => ({ authorId: authorOf(message), content: message.content, createdAt: new Date() }))
    )
    liveConversationId = grown.conversationId
    const after = await streamMemos(ctx, streamId)
    steps.push(diffStep(index + 1, memos, after, grown.uncaptured))
    memos = after
  }
  if (liveConversationId === null) throw new Error("A memo-live-capture case needs at least one step")

  return { liveConversationId, seedConversationIds, seededActive, seedUncaptured, steps }
}

export const memoLiveCaptureSuite: EvalSuite<LiveCaptureInput, LiveCaptureOutput, LiveCaptureExpected> = {
  name: "memo-live-capture",
  description: "Memo capture without timers, replayed step by step through the production pipeline",
  cases,
  setup: createSpeakers,
  task: runLiveCapture,
  evaluators: liveCaptureEvaluators,
  runEvaluators: [liveCaptureRunEvaluator],
  defaultPermutations: [{ model: MEMO_MEMORIZER_MODEL_ID, temperature: MEMO_TEMPERATURES.memorization }],
}
