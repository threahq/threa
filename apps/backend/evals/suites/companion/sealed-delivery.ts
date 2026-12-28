import {
  base64ToBytes,
  buildMessageAad,
  buildWrapAad,
  bytesToBase64,
  exportPublicKey,
  generateKeyPair,
  generateStreamKey,
  openMessageAsString,
  parseSealedPayload,
  sealMessage,
  serializeSealedPayload,
  wrapStreamKey,
  STREAM_ENVELOPE_VERSION,
} from "@threahq/crypto"
import { createModelRegistry } from "@threahq/agent-runtime"
import type { Request, Response } from "express"
import type { Pool } from "pg"
import {
  AuthorTypes,
  ENCLAVE_CALLBACK_TOKEN_HEADER,
  StreamTypes,
  type AgentStepType,
  type AuthorType,
  type EnclaveSessionAssignment,
} from "@threahq/types"
import { runEnclaveTurn, type EnclaveTurnDeps } from "@threahq/enclave/src/agent/run-turn"
import { createOpenRouterChat, type RawChatFn } from "@threahq/enclave/src/llm"
import { OPENROUTER_DEFAULT_BASE_URL } from "@threahq/enclave/src/config"
import { mintEnclaveInstanceId, mintEnclaveKeyId } from "@threahq/enclave/src/ids"
import type { EnclaveKeyPair } from "@threahq/enclave/src/keystore"
import type { EvalCase, EvalContext, EvalSuite } from "../../framework/types"
import { ARIADNE_AGENT_ID } from "../../../src/features/agents"
import { AgentConfigOverrideRepository } from "../../../src/features/agents/agent-config-override-repository"
import { AISpendGate, WorkspaceAIResidencyPolicy } from "../../../src/features/ai-usage"
import {
  E2eStreamActorsRepository,
  E2eStreamsRepository,
  StreamE2eKeyWrapsRepository,
} from "../../../src/features/e2e-streams"
import {
  EnclaveClaimService,
  EnclaveInvocationsRepository,
  EnclaveRuntimesService,
  createEnclaveSessionHandlers,
} from "../../../src/features/enclave-runtimes"
import { EventService } from "../../../src/features/messaging"
import { StreamMemberRepository, StreamRepository } from "../../../src/features/streams"
import { UserPreferencesService } from "../../../src/features/user-preferences"
import {
  enclaveInvocationId,
  messageId as generateClientMessageId,
  streamId as generateStreamId,
} from "../../../src/lib/id"
import type { CompanionExpected, CompanionInput } from "./cases"
import { companionSuite } from "./suite"
import {
  assertWebSearchEngines,
  getModelConfig,
  stubStorage,
  toTrajectoryStep,
  toWebSearchCalls,
  type CompanionStepRecord,
} from "./shared"
import type { CompanionMessage, CompanionOutput, CompanionTurn } from "./types"

const KEY_GENERATION = 0

export function sealedIneligibility({
  input,
  expectedOutput,
}: EvalCase<CompanionInput, CompanionExpected>): string | null {
  if (input.streamType !== "scratchpad")
    return "only encrypted scratchpads are covered; channels, DMs and threads are not"
  if (input.workspaceContext || input.preparedRecall) {
    return "needs workspace memory or prepared recall, which an encrypted chat cannot reach"
  }
  if (expectedOutput.responseCharacteristics?.shouldReadGuide !== undefined)
    return "grades the guide tool, which the enclave lacks"
  if (input.currentTime || input.conversationHistory?.some((message) => message.createdAt)) {
    return "pins the clock, but the claim service and the enclave read the wall clock"
  }
  if (input.conversationHistory?.some((message) => message.role === "bot" || message.role === "persona")) {
    return "has bot or other persona authors, which cannot post into an encrypted chat"
  }
  return null
}

export async function pinAriadneToEvalModel(ctx: EvalContext): Promise<void> {
  const { model } = getModelConfig(ctx)
  const current = await AgentConfigOverrideRepository.findActiveDetailByWorkspaceAndAgent(
    ctx.pool,
    ctx.workspaceId,
    ARIADNE_AGENT_ID
  )
  const written = await AgentConfigOverrideRepository.upsertActive(ctx.pool, {
    workspaceId: ctx.workspaceId,
    agentId: ARIADNE_AGENT_ID,
    patch: { model: createModelRegistry().modelIdOf(model) ?? model, escalationModel: null, temperature: null },
    expectedUpdatedAt: current?.updatedAt ?? null,
  })
  if (written.outcome === "conflict") throw new Error("Ariadne's eval model override was changed concurrently")
}

export function createEvalOpenRouterChat(ctx: EvalContext): RawChatFn {
  const apiKey = process.env.OPENROUTER_API_KEY
  if (!apiKey) throw new Error("Sealed companion evals need OPENROUTER_API_KEY")
  return trackRawChat(
    createOpenRouterChat({ openRouterApiKey: apiKey, openRouterBaseUrl: OPENROUTER_DEFAULT_BASE_URL }),
    ctx
  )
}

function trackRawChat(rawChat: RawChatFn, ctx: EvalContext): RawChatFn {
  return async (req) => {
    const { result } = await ctx.trackModelCall(`openrouter:${req.model}`, async () => {
      const result = await rawChat(req)
      return {
        result,
        usage: {
          promptTokens: result.usage?.prompt_tokens,
          completionTokens: result.usage?.completion_tokens,
          cost: result.usage?.cost,
        },
      }
    })
    return result
  }
}

export async function createEvalEnclaveKeyPair(): Promise<EnclaveKeyPair> {
  const pair = await generateKeyPair()
  const publicKey = await exportPublicKey(pair.publicKey)
  return {
    instanceId: mintEnclaveInstanceId(),
    keyId: mintEnclaveKeyId(),
    publicKeyBase64: bytesToBase64(publicKey),
    publicKey,
    privateKey: pair.privateKey,
  }
}

export interface SealedStream {
  streamId: string
  ssk: Uint8Array
}

export async function seedSealedScratchpad(
  input: CompanionInput,
  ctx: EvalContext,
  keyPair: EnclaveKeyPair
): Promise<SealedStream> {
  const { pool, workspaceId, userId } = ctx
  const streamId = generateStreamId()
  await StreamRepository.insert(pool, {
    id: streamId,
    workspaceId,
    type: StreamTypes.SCRATCHPAD,
    visibility: "private",
    companionMode: "on",
    companionPersonaId: ARIADNE_AGENT_ID,
    createdBy: userId,
  })
  await StreamMemberRepository.insert(pool, workspaceId, streamId, userId)
  await E2eStreamsRepository.markStreamE2e(pool, {
    streamId,
    workspaceId,
    ownerUserId: userId,
    ownerUserKeyId: "ukey_eval_owner",
    currentKeyGeneration: KEY_GENERATION,
  })
  await E2eStreamActorsRepository.add(pool, workspaceId, streamId, "enclave", "enclave", null)

  const ssk = generateStreamKey()
  const wrap = await wrapStreamKey({
    key: ssk,
    recipientPublicKey: keyPair.publicKey,
    aad: buildWrapAad({ streamId, keyGeneration: KEY_GENERATION, recipientKeyId: keyPair.keyId }),
  })
  await StreamE2eKeyWrapsRepository.insertMany(pool, [
    {
      workspaceId,
      streamId,
      keyGeneration: KEY_GENERATION,
      recipientKeyId: keyPair.keyId,
      recipientKind: "enclave",
      wrapEnc: bytesToBase64(wrap.enc),
      wrapCt: bytesToBase64(wrap.ct),
    },
  ])

  await new UserPreferencesService(pool).updatePreferences(workspaceId, userId, { timezone: input.timezone ?? "UTC" })
  return { streamId, ssk }
}

export async function postSealedMessage(
  ctx: EvalContext,
  stream: SealedStream,
  author: { id: string; type: AuthorType },
  content: string
): Promise<string> {
  const clientMessageId = generateClientMessageId()
  const sealed = await sealMessage({
    key: stream.ssk,
    keyGeneration: KEY_GENERATION,
    payload: serializeSealedPayload(content),
    aad: buildMessageAad({ streamId: stream.streamId, messageId: clientMessageId, senderId: author.id }),
  })
  const message = await new EventService(ctx.pool).createMessage({
    workspaceId: ctx.workspaceId,
    streamId: stream.streamId,
    authorId: author.id,
    authorType: author.type,
    contentJson: { type: "doc", content: [] },
    contentMarkdown: "",
    clientMessageId,
    ciphertext: Buffer.from(sealed.ciphertext),
    envelope: sealed.envelope,
    e2eVersion: STREAM_ENVELOPE_VERSION,
  })
  return message.id
}

function createEvalClaimService(pool: Pool): EnclaveClaimService {
  return new EnclaveClaimService({
    pool,
    storage: stubStorage,
    userPreferencesService: new UserPreferencesService(pool),
    spendGate: new AISpendGate({ pool }),
    modelPlacement: {
      modelRegistry: createModelRegistry(),
      aiResidency: new WorkspaceAIResidencyPolicy({ pool }),
      loadModelEntitlements: async () => ({ premiumModels: true, lockedModels: true }),
    },
  })
}

export async function runSealedTurn(
  ctx: EvalContext,
  enclave: { keyPair: EnclaveKeyPair; stream: SealedStream },
  text: string,
  turn: Omit<EnclaveTurnDeps, "keyPair">
): Promise<EnclaveSessionAssignment> {
  const { keyPair, stream } = enclave
  const triggerId = await postSealedMessage(ctx, stream, { id: ctx.userId, type: AuthorTypes.USER }, text)
  await EnclaveInvocationsRepository.insertPending(ctx.pool, {
    id: enclaveInvocationId(),
    workspaceId: ctx.workspaceId,
    streamId: stream.streamId,
    rootStreamId: stream.streamId,
    messageId: triggerId,
    triggeredBy: ctx.userId,
  })
  const assignment = await createEvalClaimService(ctx.pool).claimTurn(keyPair.keyId)
  if (!assignment) throw new Error("The claim service handed the eval's enclave key no turn")

  const handlers = createEnclaveSessionHandlers({
    pool: ctx.pool,
    io: { to: () => ({ emit: () => undefined }) } as never,
    eventService: new EventService(ctx.pool),
    costService: { recordUsage: async () => undefined } as never,
    modelRegistry: createModelRegistry(),
  })
  const callback = (body: unknown): [Request, Response] => {
    const req = {
      params: { id: assignment.sessionId },
      header: (name: string) => (name === ENCLAVE_CALLBACK_TOKEN_HEADER ? assignment.callbackToken : undefined),
      body,
    } as unknown as Request
    const res = { status: () => res, json: () => res, end: () => res } as unknown as Response
    return [req, res]
  }

  const result = await runEnclaveTurn(
    {
      ...turn,
      keyPair,
      onMessage: async (reply) => {
        await turn.onMessage(reply)
        await handlers.message(...callback(reply))
      },
    },
    assignment
  )
  await handlers.complete(...callback(result))
  return assignment
}

export async function runSealedCompanionTask(
  input: CompanionInput,
  ctx: EvalContext,
  deps: { rawChat: RawChatFn }
): Promise<CompanionOutput> {
  if (!input.message.trim()) {
    return { input, messages: [], responded: false }
  }

  try {
    assertWebSearchEngines(ctx)
    const keyPair = await createEvalEnclaveKeyPair()
    await new EnclaveRuntimesService(ctx.pool).registerKey(keyPair)
    const stream = await seedSealedScratchpad(input, ctx, keyPair)
    const user = { id: ctx.userId, type: AuthorTypes.USER }
    const ariadne = { id: ARIADNE_AGENT_ID, type: AuthorTypes.PERSONA }
    for (const message of input.conversationHistory ?? []) {
      await postSealedMessage(ctx, stream, message.role === "assistant" ? ariadne : user, message.content)
    }

    const open = async (sealed: {
      ciphertext: string
      envelope: { v: number; keyGeneration: number; iv: string; aad: string }
    }) =>
      parseSealedPayload(
        await openMessageAsString({
          key: stream.ssk,
          envelope: sealed.envelope,
          ciphertext: base64ToBytes(sealed.ciphertext),
        })
      )

    const runTurn = async (
      message: string
    ): Promise<CompanionTurn & { toolCalls: CompanionOutput["toolCalls"]; firstReplyMs?: number }> => {
      const messages: CompanionMessage[] = []
      const steps = new Map<string, CompanionStepRecord>()
      const startStep = (stepId: string, stepType: AgentStepType): CompanionStepRecord => {
        const step = steps.get(stepId) ?? {
          stepType,
          content: null,
          sources: null,
          startedAt: new Date(),
          completedAt: null,
        }
        steps.set(stepId, step)
        return step
      }

      const startedAt = Date.now()
      let firstReplyMs: number | undefined
      await runSealedTurn(ctx, { keyPair, stream }, message, {
        rawChat: deps.rawChat,
        onMessage: async (reply) => {
          firstReplyMs ??= Date.now() - startedAt
          messages.push({ content: (await open(reply)).contentMarkdown })
        },
        onStepStarted: async (started) => {
          startStep(started.stepId, started.stepType)
        },
        onStep: async (sealed) => {
          const step = startStep(sealed.stepId, sealed.stepType)
          const { contentMarkdown, sources } = await open(sealed)
          step.stepType = sealed.stepType
          step.content = contentMarkdown
          step.sources = sources
          step.completedAt = new Date()
        },
        onSubstep: async () => {},
        pollNewMessages: async () => [],
        abortSignal: ctx.signal,
        tools: { webSearchEngines: ctx.credentials.webSearchEngines },
      })

      const records = [...steps.values()]
      return {
        message,
        messages,
        toolCalls: toWebSearchCalls(records),
        trajectory: records.map(toTrajectoryStep),
        firstReplyMs,
      }
    }

    const earlierTurns: CompanionTurn[] = []
    for (const turn of input.earlierTurns ?? []) {
      const { message, messages, trajectory } = await runTurn(turn.message)
      earlierTurns.push({ message, messages, trajectory })
    }
    const { messages, toolCalls, trajectory, firstReplyMs } = await runTurn(input.message)

    return {
      input,
      messages,
      responded: messages.length > 0,
      toolCalls,
      trajectory,
      ...(earlierTurns.length > 0 ? { earlierTurns } : {}),
      firstReplyMs,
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

export const companionSealedSuite: EvalSuite<CompanionInput, CompanionOutput, CompanionExpected> = {
  ...companionSuite,
  name: "companion-sealed",
  description: "Runs the companion cases an encrypted scratchpad supports through the real enclave turn",
  cases: companionSuite.cases.filter((caseItem) => sealedIneligibility(caseItem) === null),
  setup: pinAriadneToEvalModel,
  task: (input, ctx) => runSealedCompanionTask(input, ctx, { rawChat: createEvalOpenRouterChat(ctx) }),
}
