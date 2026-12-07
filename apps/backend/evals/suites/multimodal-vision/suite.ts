/**
 * Multimodal Vision Evaluation Suite
 *
 * Tests the agent's ability to see and understand images when using vision-capable models.
 * Uses the PRODUCTION PersonaAgent.run() directly - no duplicated prompts or graphs.
 *
 * ## Usage
 *
 *   # Run all vision tests
 *   bun run eval -- -s multimodal-vision
 *
 *   # Run specific cases
 *   bun run eval -- -s multimodal-vision -c vision-red-square-001
 *
 *   # Compare vision models
 *   bun run eval -- -s multimodal-vision -m openrouter:anthropic/claude-sonnet-4.5,openrouter:google/gemini-2.5-flash
 *
 * ## Case ID Format
 *
 * Case IDs follow the pattern: vision-{description}-{number}
 * Examples:
 *   - vision-red-square-001
 *   - vision-describe-image-001
 */

import { DisabledAnalyticsReporter } from "@threahq/backend-common"
import type { EvalSuite, EvalContext } from "../../framework/types"
import { multimodalVisionCases, type MultimodalVisionInput, type MultimodalVisionExpected } from "./cases"
import type { MultimodalVisionOutput, VisionMessage } from "./types"
import {
  respondedEvaluator,
  contentMentionsEvaluator,
  noHallucinationEvaluator,
  createImageUnderstandingEvaluator,
  visionAccuracyEvaluator,
  averageUnderstandingEvaluator,
  hallucinationRateEvaluator,
} from "./evaluators"
import {
  ARIADNE_AGENT_ID,
  COMPANION_MODEL_ID,
  COMPANION_TEMPERATURE,
  COMPANION_SUMMARY_MODEL_ID,
  COMPANION_SUMMARY_TEMPERATURE,
  PersonaAgent,
  type PersonaAgentInput,
  type PersonaAgentDeps,
  WorkspaceAgent,
  PeopleResolver,
  GeneralResearcher,
  PersonaRepository,
  TraceEmitter,
  SessionAbortRegistry,
  ConversationSummaryService,
  buildAgentMessageContent,
} from "../../../src/features/agents"
import { UserPreferencesService } from "../../../src/features/user-preferences"
import { createThreaMemoryHost, threaStreamGate } from "../../../src/features/memos"
import {
  EmbeddingService,
  DecisionsRelevanceScorer,
  MemoExplorerService,
  PreparedRecall,
  PREPARED_RECALL_QUESTION,
  Reranker,
  SearchService,
  SearchQueryExpander,
  SearchRefiner,
} from "@threahq/memory"
import { StreamRepository, StreamMemberRepository } from "../../../src/features/streams"
import { MessageRepository, EventService } from "../../../src/features/messaging"
import {
  AttachmentRepository,
  AttachmentExtractionRepository,
  AttachmentService,
  createMalwareScanner,
} from "../../../src/features/attachments"
import { createModelRegistry, DecisionsAvailability, type ModelRegistry } from "@threahq/agent-runtime"
import { WorkspaceAIResidencyPolicy } from "../../../src/features/ai-usage"
import type { StorageProvider } from "../../../src/lib/storage/s3-client"
import type { Server } from "socket.io"
import { parseMarkdown } from "@threahq/prosemirror"
import { AuthorTypes, StreamTypes, ExtractionContentTypes, ProcessingStatuses } from "@threahq/types"
import { ulid } from "ulid"
import {
  streamId as generateStreamId,
  attachmentId as generateAttachmentId,
  extractionId as generateExtractionId,
} from "../../../src/lib/id"
import { insertEvalPersona } from "../../framework/eval-persona"

/** Default vision model for eval (must support image input) */
const VISION_MODEL_ID = "openrouter:anthropic/claude-sonnet-4.5"

/**
 * Get model configuration from context.
 * Uses permutation override if provided, otherwise production defaults.
 */
function getModelConfig(ctx: EvalContext): { model: string; temperature: number } {
  const override = ctx.componentOverrides?.["companion"]
  return {
    model: override?.model ?? ctx.permutation.model,
    temperature: override?.temperature ?? ctx.permutation.temperature ?? COMPANION_TEMPERATURE,
  }
}

/**
 * Create a mock storage provider that returns images from a map.
 * Used for eval to avoid needing real S3/MinIO.
 */
function createMockStorage(images: Map<string, Buffer>): StorageProvider {
  return {
    async getObjectStat(key: string): Promise<{ sizeBytes: number; etag: string }> {
      const image = images.get(key)
      return { sizeBytes: image ? image.byteLength : 0, etag: "stub-etag" }
    },
    async objectExists(key: string): Promise<boolean> {
      return images.has(key)
    },
    async getObjectSize(key: string): Promise<number> {
      const buffer = images.get(key)
      if (!buffer) {
        throw new Error(`Mock storage: key not found: ${key}`)
      }
      return buffer.length
    },
    async getSignedDownloadUrl(key: string): Promise<string> {
      return `mock://storage/${key}`
    },
    async getObject(key: string): Promise<Buffer> {
      const buffer = images.get(key)
      if (!buffer) {
        throw new Error(`Mock storage: key not found: ${key}`)
      }
      return buffer
    },
    async getObjectRange(key: string, start: number, end: number): Promise<Buffer> {
      const buffer = images.get(key)
      if (!buffer) {
        throw new Error(`Mock storage: key not found: ${key}`)
      }
      return buffer.subarray(start, end + 1)
    },
    async getObjectStream(): Promise<never> {
      throw new Error("Not implemented in mock")
    },
    async getObjectContent(): Promise<never> {
      throw new Error("Not implemented in mock")
    },
    async putObject(): Promise<void> {
      // No-op for mock
    },
    async putObjectFile(): Promise<void> {},
    async delete(): Promise<void> {
      // No-op for mock
    },
    async copyObject(): Promise<void> {
      // No-op for mock
    },
    async createMultipartUpload(): Promise<string> {
      throw new Error("Not implemented in mock")
    },
    async getSignedUploadPartUrl(): Promise<string> {
      throw new Error("Not implemented in mock")
    },
    async listUploadedParts(): Promise<null> {
      throw new Error("Not implemented in mock")
    },
    async completeMultipartUpload(): Promise<boolean> {
      throw new Error("Not implemented in mock")
    },
    async abortMultipartUpload(): Promise<void> {
      throw new Error("Not implemented in mock")
    },
    async putObjectStream(): Promise<void> {
      throw new Error("Not implemented in mock")
    },
  }
}

/**
 * Set up test data for a multimodal vision eval case.
 * Creates eval persona row, stream, trigger message with image attachment, and populates mock storage.
 * Template config comes from built-in Ariadne (`built-in-agents.ts`) plus workspace overrides.
 */
async function setupTestData(
  input: MultimodalVisionInput,
  ctx: EvalContext,
  mockImages: Map<string, Buffer>
): Promise<{
  personaId: string
  streamId: string
  messageId: string
}> {
  const pool = ctx.pool
  const modelConfig = getModelConfig(ctx)

  const templatePersona = await PersonaRepository.findById(pool, ctx.workspaceId, ARIADNE_AGENT_ID)
  if (!templatePersona) {
    throw new Error(`Could not resolve built-in companion persona ${ARIADNE_AGENT_ID} (see built-in-agents.ts)`)
  }
  if (!templatePersona.systemPrompt) {
    throw new Error(`Built-in companion persona ${ARIADNE_AGENT_ID} has no system prompt`)
  }

  // Copy resolved config into a throwaway row with the eval permutation model (vision-capable).
  const testPersonaId = await insertEvalPersona(pool, {
    template: templatePersona,
    model: modelConfig.model,
    slugPrefix: "eval-vision",
    name: "Ariadne (Vision Eval)",
  })

  // Create a scratchpad stream (simplest context for vision testing)
  const testStreamId = generateStreamId()
  await StreamRepository.insert(pool, {
    id: testStreamId,
    workspaceId: ctx.workspaceId,
    type: StreamTypes.SCRATCHPAD,
    displayName: `Vision Eval ${ulid().toLowerCase().slice(0, 8)}`,
    visibility: "private",
    companionMode: "on",
    companionPersonaId: testPersonaId,
    createdBy: ctx.userId,
  })

  // Add user as stream member
  await StreamMemberRepository.insert(pool, ctx.workspaceId, testStreamId, ctx.userId)

  // Create event service for message creation
  const eventService = new EventService(pool)

  // Create the trigger message
  const triggerMessage = await eventService.createMessage({
    workspaceId: ctx.workspaceId,
    streamId: testStreamId,
    authorId: ctx.userId,
    authorType: AuthorTypes.USER,
    contentJson: parseMarkdown(input.message),
    contentMarkdown: input.message,
  })

  // Create attachment record for the image
  const testAttachmentId = generateAttachmentId()
  const storagePath = `eval/${testAttachmentId}/${input.imageFilename}`

  // Decode base64 and store in mock storage
  const imageBuffer = Buffer.from(input.imageBase64, "base64")
  mockImages.set(storagePath, imageBuffer)

  // Insert attachment record
  await AttachmentRepository.insert(pool, {
    id: testAttachmentId,
    workspaceId: ctx.workspaceId,
    streamId: testStreamId,
    uploadedBy: ctx.userId,
    filename: input.imageFilename,
    mimeType: input.imageMimeType,
    sizeBytes: imageBuffer.length,
    storagePath,
    storageProvider: "s3",
  })

  // Attach to message
  await AttachmentRepository.attachToMessage(pool, ctx.workspaceId, [testAttachmentId], triggerMessage.id, testStreamId)

  // Mark as processed (so it's ready for agent)
  await AttachmentRepository.updateProcessingStatus(
    pool,
    ctx.workspaceId,
    testAttachmentId,
    ProcessingStatuses.COMPLETED
  )

  // Create an extraction record with image caption (simulating what the image processing pipeline would create)
  await AttachmentExtractionRepository.insert(pool, {
    id: generateExtractionId(),
    attachmentId: testAttachmentId,
    workspaceId: ctx.workspaceId,
    contentType: ExtractionContentTypes.PHOTO,
    summary: input.imageDescription,
    fullText: null,
  })

  return {
    personaId: testPersonaId,
    streamId: testStreamId,
    messageId: triggerMessage.id,
  }
}

/**
 * Task function that runs the persona agent using production code paths.
 *
 * Uses PersonaAgent.run() directly - the same code path as production (INV-45).
 * No duplicated prompts, no manual graph creation.
 */
async function runVisionTask(input: MultimodalVisionInput, ctx: EvalContext): Promise<MultimodalVisionOutput> {
  if (!input.message.trim()) {
    return {
      input,
      messages: [],
      responded: false,
      error: "Empty message",
    }
  }

  // Mock storage for this case's images
  const mockImages = new Map<string, Buffer>()

  try {
    // Set up test data in the database
    const { personaId, streamId, messageId } = await setupTestData(input, ctx, mockImages)

    // Create dependencies for PersonaAgent
    const embeddingService = new EmbeddingService({ ai: ctx.ai })
    const userPreferencesService = new UserPreferencesService(ctx.pool)
    const workspaceAgent = new WorkspaceAgent({
      pool: ctx.pool,
      ai: ctx.ai,
      configResolver: ctx.configResolver,
      embeddingService,
      peopleResolver: new PeopleResolver({
        ai: ctx.ai,
        residency: new WorkspaceAIResidencyPolicy({ pool: ctx.pool }),
        availability: new DecisionsAvailability(),
      }),
    })
    const generalResearcher = new GeneralResearcher({ ai: ctx.ai, configResolver: ctx.configResolver })
    const memoExplorerService = new MemoExplorerService({
      pool: ctx.pool,
      host: createThreaMemoryHost({ residency: new WorkspaceAIResidencyPolicy({ pool: ctx.pool }) }),
      embeddingService,
      reranker: new Reranker({ ai: ctx.ai, subject: "knowledge memos", functionId: "memo-rerank" }),
    })
    const searchService = new SearchService({
      pool: ctx.pool,
      embeddingService,
      queryExpander: new SearchQueryExpander({ ai: ctx.ai }),
      relevanceScorer: new DecisionsRelevanceScorer({
        ai: ctx.ai,
        subject: "chat messages",
        functionId: "search-score",
      }),
      memoSearch: memoExplorerService,
      refiner: new SearchRefiner({ ai: ctx.ai }),
      streams: threaStreamGate,
    })

    // Mock storage provider that returns our test images
    const mockStorage = createMockStorage(mockImages)
    const attachmentService = new AttachmentService(
      ctx.pool,
      mockStorage,
      createMalwareScanner(mockStorage, { malwareScanEnabled: false })
    )

    // Model registry for vision capability checks
    const modelRegistry = createModelRegistry()

    // Stub Socket.io server for tracing
    const stubIo = { to: () => ({ to: () => ({ emit: () => {} }), emit: () => {} }) } as unknown as Server
    const traceEmitter = new TraceEmitter({ io: stubIo, pool: ctx.pool })

    // Create message and thread callbacks using EventService
    const evalEventService = new EventService(ctx.pool)

    const createMessage: PersonaAgentDeps["createMessage"] = async (params) => {
      const message = await evalEventService.createMessage({
        workspaceId: params.workspaceId,
        streamId: params.streamId,
        authorId: params.authorId,
        authorType: params.authorType,
        ...(await buildAgentMessageContent({ pool: ctx.pool, ...params })),
        sources: params.sources,
        accessibleStreamIds: params.accessibleStreamIds,
      })
      return { id: message.id }
    }

    const editMessage: PersonaAgentDeps["editMessage"] = async (params) => {
      const message = await evalEventService.editMessageInternal({
        workspaceId: params.workspaceId,
        streamId: params.streamId,
        messageId: params.messageId,
        ...(await buildAgentMessageContent({ pool: ctx.pool, ...params })),
        actorId: params.actorId,
        actorType: "persona",
        accessibleStreamIds: params.accessibleStreamIds,
      })
      return message ? { id: message.id } : null
    }

    const deleteMessage: PersonaAgentDeps["deleteMessage"] = async (params) => {
      const message = await evalEventService.deleteMessageInternal({
        workspaceId: params.workspaceId,
        streamId: params.streamId,
        messageId: params.messageId,
        actorId: params.actorId,
        actorType: "persona",
      })
      return message ? { id: message.id } : null
    }

    const addReaction: PersonaAgentDeps["addReaction"] = async (params) => {
      const result = await evalEventService.addReactionInternal({
        workspaceId: params.workspaceId,
        streamId: params.streamId,
        messageId: params.messageId,
        emoji: params.emoji,
        userId: params.actorId,
        actorType: "persona",
      })
      return result ? { id: result.message.id } : null
    }

    const removeReaction: PersonaAgentDeps["removeReaction"] = async (params) => {
      const result = await evalEventService.removeReactionInternal({
        workspaceId: params.workspaceId,
        streamId: params.streamId,
        messageId: params.messageId,
        emoji: params.emoji,
        userId: params.actorId,
        actorType: "persona",
      })
      return result ? { id: result.message.id } : null
    }

    const createThread: PersonaAgentDeps["createThread"] = async (params) => {
      const threadId = generateStreamId()
      await StreamRepository.insert(ctx.pool, {
        id: threadId,
        workspaceId: params.workspaceId,
        type: StreamTypes.THREAD,
        visibility: "private",
        companionMode: "off",
        createdBy: params.createdBy,
        parentStreamId: params.parentStreamId,
        parentAnchorId: params.parentAnchorId,
      })
      return { id: threadId }
    }

    // Create PersonaAgent with real dependencies including vision support
    const conversationSummaryService = new ConversationSummaryService({
      ai: ctx.ai,
      modelId: COMPANION_SUMMARY_MODEL_ID,
      temperature: COMPANION_SUMMARY_TEMPERATURE,
    })
    const personaAgent = new PersonaAgent({
      configResolver: ctx.configResolver,
      aiResidency: new WorkspaceAIResidencyPolicy({ pool: ctx.pool }),
      decisionsAvailability: new DecisionsAvailability(),
      pool: ctx.pool,
      ai: ctx.ai,
      traceEmitter,
      sessionAbortRegistry: new SessionAbortRegistry(),
      userPreferencesService,
      workspaceAgent,
      generalResearcher,
      searchService,
      conversationSummaryService,
      attachmentService,
      memoExplorerService,
      preparedRecall: new PreparedRecall({
        analyticsReporter: new DisabledAnalyticsReporter(),
        memoExplorerService,
        scorer: new DecisionsRelevanceScorer({
          ai: ctx.ai,
          subject: "knowledge memos",
          question: PREPARED_RECALL_QUESTION,
          functionId: "prepared-recall-score",
        }),
      }),
      storage: mockStorage,
      modelRegistry,
      createMessage,
      editMessage,
      deleteMessage,
      addReaction,
      removeReaction,
      createThread,
    })

    // Build PersonaAgentInput
    const agentInput: PersonaAgentInput = {
      workspaceId: ctx.workspaceId,
      streamId,
      messageId,
      personaId,
      serverId: `eval-server-${ulid()}`,
      initiatingUserId: ctx.userId,
      purpose: { kind: "catch_up" }, // Companion mode
    }

    // Run the agent!
    await personaAgent.run(agentInput)

    // Read back messages sent by the agent
    const allMessages = await MessageRepository.list(ctx.pool, ctx.workspaceId, streamId, { limit: 100 })
    const agentMessages = allMessages.filter((m) => m.authorId === personaId)

    const messages: VisionMessage[] = agentMessages.map((m) => ({
      content: m.contentMarkdown,
    }))

    return {
      input,
      messages,
      responded: messages.length > 0,
    }
  } catch (error) {
    return {
      input,
      messages: [],
      responded: false,
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

/**
 * Multimodal Vision Evaluation Suite
 */
export const multimodalVisionSuite: EvalSuite<MultimodalVisionInput, MultimodalVisionOutput, MultimodalVisionExpected> =
  {
    name: "multimodal-vision",
    description: "Evaluates agent ability to see and understand images with vision-capable models",

    cases: multimodalVisionCases,

    task: runVisionTask,

    evaluators: [
      respondedEvaluator,
      contentMentionsEvaluator,
      noHallucinationEvaluator,
      createImageUnderstandingEvaluator(),
    ],

    runEvaluators: [visionAccuracyEvaluator, averageUnderstandingEvaluator, hallucinationRateEvaluator],

    defaultPermutations: [
      {
        model: VISION_MODEL_ID,
        temperature: COMPANION_TEMPERATURE,
      },
    ],
  }

export default multimodalVisionSuite
