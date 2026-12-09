import { isDecisionsModel, type ComponentConfig, type ConfigResolver } from "@threahq/agent-runtime"
import type { EvalSuite, EvalContext } from "../../framework/types"
import { boundaryExtractionCases } from "./cases"
import type {
  BoundaryExtractionInput,
  BoundaryExtractionOutput,
  BoundaryExtractionExpected,
  EvalMessage,
} from "./types"
import {
  conversationDecisionEvaluator,
  topicContainsEvaluator,
  topicNotContainsEvaluator,
  confidenceEvaluator,
  completenessUpdateEvaluator,
  reassignmentEvaluator,
  accuracyEvaluator,
  decisionAccuracyEvaluator,
  averageConfidenceEvaluator,
} from "./evaluators"
import {
  DECISIONS_MODEL_ID,
  BOUNDARY_EXTRACTION_MODEL_ID,
  BOUNDARY_EXTRACTION_TEMPERATURE,
  DecisionsBoundaryExtractor,
  LLMBoundaryExtractor,
  type ExtractionContext,
} from "@threahq/memory"
import type { AnyComponentConfig } from "../../../src/lib/ai/config-resolver"
import type { Message } from "../../../src/features/messaging"
import { ulid } from "ulid"

const DEFAULT_RECENT_MESSAGE_MINUTES_AGO = 2
const DEFAULT_CONVERSATION_LAST_ACTIVITY_MINUTES_AGO = 2

function toMessage(
  evalMsg: EvalMessage,
  streamId: string,
  sequence: number,
  now: Date,
  defaultMinutesAgo = 0
): Message {
  const minutesAgo = evalMsg.minutesAgo ?? defaultMinutesAgo
  return {
    id: evalMsg.id ?? `msg_${ulid()}`,
    streamId,
    sequence: BigInt(sequence),
    authorId: evalMsg.authorId,
    authorType: evalMsg.authorType,
    contentJson: {
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text: evalMsg.contentMarkdown }] }],
    },
    contentMarkdown: evalMsg.contentMarkdown,
    replyCount: 0,
    reactions: {},
    metadata: {},
    conversationIntent: null,
    revision: 1,
    clientMessageId: null,
    sentVia: null,
    editedAt: null,
    deletedAt: null,
    createdAt: new Date(now.getTime() - minutesAgo * 60_000),
    ciphertext: null,
    envelope: null,
    e2eVersion: null,
  }
}

function buildExtractionContext(input: BoundaryExtractionInput, workspaceId: string): ExtractionContext {
  const streamId = `stream_${ulid()}`
  const now = new Date()

  return {
    newMessage: toMessage(input.newMessage, streamId, 1, now),
    recentMessages: (input.recentMessages || []).map((m, i) =>
      toMessage(m, streamId, i + 2, now, DEFAULT_RECENT_MESSAGE_MINUTES_AGO)
    ),
    activeConversations: (input.activeConversations || []).map((c) => {
      const { lastActivityMinutesAgo, contextMessageIds, ...fields } = c
      return {
        ...fields,
        summary: c.summary ?? null,
        status: c.status ?? "active",
        lastActivityAt: new Date(
          now.getTime() - (lastActivityMinutesAgo ?? DEFAULT_CONVERSATION_LAST_ACTIVITY_MINUTES_AGO) * 60_000
        ),
        contextMessageIds: contextMessageIds ?? [],
      }
    }),
    replyTargets: input.replyTargets,
    streamType: input.streamType || "scratchpad",
    workspaceId,
  }
}

const NAMING_CONFIG_RESOLVER: ConfigResolver = {
  async resolve<T extends AnyComponentConfig = ComponentConfig>(): Promise<T> {
    return { modelId: BOUNDARY_EXTRACTION_MODEL_ID, temperature: BOUNDARY_EXTRACTION_TEMPERATURE } as T
  },
}

async function runBoundaryExtractionTask(
  input: BoundaryExtractionInput,
  ctx: EvalContext
): Promise<BoundaryExtractionOutput> {
  const extractor = isDecisionsModel(ctx.permutation.model)
    ? new DecisionsBoundaryExtractor(ctx.ai, NAMING_CONFIG_RESOLVER, ctx.permutation.model)
    : new LLMBoundaryExtractor(ctx.ai, ctx.configResolver)
  const extractionContext = buildExtractionContext(input, ctx.workspaceId)

  try {
    const result = await extractor.extract(extractionContext)
    const primaries = result.assignments.filter((a) => a.isPrimary)
    if (primaries.length !== 1) {
      throw new Error(`Extractor returned ${primaries.length} primary assignments, expected exactly 1`)
    }
    const primary = primaries[0]

    return {
      input,
      conversationId: primary.conversationId,
      newConversationTopic: result.newConversationTopic,
      completenessUpdates: result.completenessUpdates,
      reassignments: result.reassignments?.map((r) => ({
        messageId: r.messageId,
        toConversationId: r.toConversationId,
      })),
      confidence: result.confidence,
    }
  } catch (error) {
    return {
      input,
      conversationId: null,
      confidence: 0,
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

export const boundaryExtractionSuite: EvalSuite<
  BoundaryExtractionInput,
  BoundaryExtractionOutput,
  BoundaryExtractionExpected
> = {
  name: "boundary-extraction",
  description: "Tests conversation boundary classification accuracy",

  cases: boundaryExtractionCases,

  task: runBoundaryExtractionTask,

  evaluators: [
    conversationDecisionEvaluator,
    topicContainsEvaluator,
    topicNotContainsEvaluator,
    confidenceEvaluator,
    completenessUpdateEvaluator,
    reassignmentEvaluator,
  ],

  runEvaluators: [accuracyEvaluator, decisionAccuracyEvaluator, averageConfidenceEvaluator],

  defaultPermutations: [
    { model: DECISIONS_MODEL_ID },
    { model: BOUNDARY_EXTRACTION_MODEL_ID, temperature: BOUNDARY_EXTRACTION_TEMPERATURE },
  ],
}
