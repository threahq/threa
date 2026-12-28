import { modelMessageSchema, type LanguageModel, type ModelMessage } from "ai"
import { z } from "zod"
import { logger as baseLogger } from "@threahq/agent-runtime/logger"
import type { WebSearchEngine } from "@threahq/agent-runtime/runtime"
import { repairMessageReferences } from "@threahq/prosemirror/message-reference-repair"
import {
  base64ToBytes,
  buildMessageAad,
  buildNameAad,
  buildSummaryAad,
  buildTranscriptAad,
  buildWrapAad,
  bytesToBase64,
  decryptAttachmentBytes,
  isAadFor,
  isMessageAadFor,
  openMessageAsString,
  parseSealedPayload,
  sealMessage,
  serializeSealedPayload,
  unwrapStreamKey,
  utf8Encode,
  type AttachmentRef,
} from "@threahq/crypto"
import {
  ENCLAVE_TRANSCRIPT_REPLAY_BUDGET_BYTES,
  type EnclaveMidTurnMessage,
  type EnclavePriorTranscript,
  type EnclaveSealedMessage,
  type EnclaveSealedStreamMessage,
  type EnclaveSessionAssignment,
  type EnclaveSessionResult,
  type SealedReply,
  type SealedStep,
  type SealedStepStart,
  type EnclaveSealedSubstep,
  type EnclaveSealedSummary,
  type EnclaveNamingDecision,
  type EnclaveSskWrap,
} from "@threahq/types"
import {
  EnclaveTurnDriver,
  TurnDeliveries,
  declaredUnsupported,
  TurnDigestCollector,
  buildToolPromptSections,
  formatTurnDigestsForPrompt,
  generateTurnDigest,
  parseTurnDigestStepContent,
  foldRollingSummary,
  formatConversationMemoryForPrompt,
  formatMessagesWithTemporal,
  ROLLING_SUMMARY_BATCH_SIZE,
  ROLLING_SUMMARY_MAX_BATCHES,
  replayableTranscript,
  isNewSinceReplay,
  maskDeletedMessages,
  messageTag,
  replayStored,
  type NewMessageAwareness,
  type ReplaySession,
  type FormattableMessage,
  type NewMessageInfo,
  type RollingSummaryMessage,
  type TurnDigestPromptEntry,
  type TurnRequest,
  type TurnSink,
} from "@threahq/agent-runtime/runtime"
import type { EnclaveKeyPair } from "../keystore"
import { withModelFallback, type RawChatFn } from "../llm"
import { mintMessageId } from "../ids"
import { createEnclaveAI, type UsageAccumulator } from "./enclave-ai"
import { EnclaveTraceObserver } from "./trace-observer"
import { buildEnclaveTools, encryptedChatGuardian } from "./tools"
import { decodeUtf8 } from "./attachment-tool"
import { advanceNamingInstruction, evaluateNaming } from "./naming-evaluator"

const logger = baseLogger.child({ name: "enclave-interjection" })

export class InvokeError extends Error {}

export interface EnclaveTurnDeps {
  keyPair: EnclaveKeyPair
  rawChat: RawChatFn
  onMessage: (reply: SealedReply) => Promise<void>
  onStepStarted: (step: SealedStepStart) => Promise<void>
  onStep: (step: SealedStep) => Promise<void>
  onSubstep: (substep: EnclaveSealedSubstep) => Promise<void>
  onNamingDecision?: (decision: EnclaveNamingDecision) => Promise<void>
  namingQuietMs?: number
  onSealedSummary?: (sealed: EnclaveSealedSummary) => Promise<void>
  abortSignal?: AbortSignal
  usage?: UsageAccumulator
  pollNewMessages?: (afterSequence: bigint) => Promise<EnclaveMidTurnMessage[]>
  tools?: {
    webSearchEngines?: WebSearchEngine[]
  }
}

export async function runEnclaveTurn(
  deps: EnclaveTurnDeps,
  request: EnclaveSessionAssignment
): Promise<EnclaveSessionResult> {
  const { keyPair, rawChat, onMessage, onStepStarted, onStep, onSubstep, tools, abortSignal } = deps
  const { pollNewMessages, onSealedSummary, onNamingDecision } = deps

  const sskByGeneration = new Map<number, Uint8Array>()
  for (const wrap of request.wraps) {
    sskByGeneration.set(wrap.keyGeneration, await unwrap(keyPair, request.streamId, wrap))
  }

  const ciphertextById = new Map((request.attachmentCiphertexts ?? []).map((a) => [a.attachmentId, a.ciphertext]))
  const refsById = new Map<string, AttachmentRef>()
  const messageRefsById = new Map<string, { messageId: string; streamId: string }>()

  const isSealedFor = (item: EnclaveSealedStreamMessage | EnclaveMidTurnMessage) =>
    isMessageAadFor(item.envelope.aad, {
      streamId: request.streamId,
      messageIds: item.clientMessageId ? [item.messageId, item.clientMessageId] : [item.messageId],
      senderId: item.authorId,
    })
  const roleOf = (item: EnclaveSealedStreamMessage) =>
    item.authorId === request.reply.senderId ? ("assistant" as const) : ("user" as const)
  const actorNames = new Map<string, string>()
  const openSealed = async (item: EnclaveSealedStreamMessage, ssk: Uint8Array): Promise<OpenedMessage> => {
    const raw = await openMessageAsString({
      key: ssk,
      envelope: item.envelope,
      ciphertext: base64ToBytes(item.ciphertext),
    })
    const { contentMarkdown, attachmentRefs } = parseSealedPayload(raw)
    for (const ref of attachmentRefs) refsById.set(ref.attachmentId, ref)
    actorNames.set(item.authorId, item.authorName)
    messageRefsById.set(item.messageId, { messageId: item.messageId, streamId: request.streamId })
    return {
      role: roleOf(item),
      content: contentMarkdown,
      attachmentRefs,
      formattable: {
        id: item.messageId,
        authorId: item.authorId,
        authorType: item.authorType,
        createdAt: new Date(item.createdAt),
        contentMarkdown,
        attachments: attachmentRefs.map((ref) => ({
          id: ref.attachmentId,
          filename: ref.filename,
          mimeType: ref.mimeType,
        })),
      },
    }
  }

  const opened: OpenedHistoryItem[] = []
  for (const item of request.history) {
    const ssk = sskByGeneration.get(item.envelope.keyGeneration)
    if (!ssk) continue
    if (!isSealedFor(item)) {
      logger.warn(
        { sessionId: request.sessionId, sequence: item.sequence },
        "History item's seal does not match its metadata; dropped"
      )
      continue
    }
    opened.push({ sequence: BigInt(item.sequence), ...(await openSealed(item, ssk)) })
  }

  let threadOpening: OpenedMessage | null = null
  const sealedOpening = request.threadOpening
  const openingSsk = sealedOpening && sskByGeneration.get(sealedOpening.envelope.keyGeneration)
  if (sealedOpening && openingSsk) {
    if (!isSealedFor(sealedOpening)) {
      logger.warn({ sessionId: request.sessionId }, "Thread opening's seal does not match its metadata; dropped")
    } else {
      try {
        threadOpening = await openSealed(sealedOpening, openingSsk)
      } catch {
        logger.warn({ sessionId: request.sessionId }, "Thread opening could not be opened; the turn runs without it")
      }
    }
  }

  const promptSsk = sskByGeneration.get(request.prompt.envelope.keyGeneration)
  if (!promptSsk) throw new InvokeError("No SSK wrap for the prompt's key generation")
  if (!isSealedFor(request.prompt)) throw new InvokeError("The prompt's seal does not match its metadata")
  const prompt = await openSealed(request.prompt, promptSsk)
  const promptText = prompt.content

  const sessionStreamId = request.triggerStreamId
  const replay = replayStored(
    {
      compaction: null,
      compactedSessions: [],
      sessions: sessionStreamId
        ? await openPriorTranscripts({
            items: request.priorTranscripts ?? [],
            rootStreamId: request.streamId,
            sessionStreamId,
            sessionId: request.sessionId,
            sskByGeneration,
          })
        : [],
    },
    { isHidden: () => false, log: logger }
  )
  const replayed = maskDeletedMessages(replay.messages, new Set(request.deletedMessageIds ?? []))
  const personaId = request.reply.senderId
  const newSinceReplay = opened.filter((item) =>
    isNewSinceReplay(
      { id: item.formattable.id, authorId: item.formattable.authorId, sequence: item.sequence },
      replay,
      personaId
    )
  )
  const replayedIds = new Set([
    ...replay.sentMessageIds,
    ...replay.messages.flatMap((message) => messageTag(message)?.messageId ?? []),
  ])
  const unreplayed = opened.filter((item) => item.sequence <= replay.floor && !replayedIds.has(item.formattable.id))

  const { kept, overflow } = splitVerbatimWindow(
    newSinceReplay,
    promptText.length + (threadOpening?.content.length ?? 0),
    request.maxChars
  )
  const formatOptions = { selfId: personaId, temporal: request.temporal, actorNames }
  const opening = threadOpening ? [threadOpening.formattable] : []
  const formatted = formatMessagesWithTemporal(
    [...opening, ...kept.map((item) => item.formattable), prompt.formattable],
    formatOptions
  )
  const formattedPrompt = formatted[formatted.length - 1].content as string
  const promptContent = await buildUserContent(formattedPrompt, prompt.attachmentRefs, ciphertextById)
  const promptMessage = { role: "user", content: promptContent } as ModelMessage
  const newInput: ModelMessage[] = [...formatted.slice(opening.length, -1), promptMessage]
  const messages: ModelMessage[] = [...formatted.slice(0, opening.length), ...replayed, ...newInput]

  const replySsk = sskByGeneration.get(request.reply.keyGeneration)
  if (!replySsk) throw new InvokeError("No SSK wrap for the reply's key generation")

  const digestEntries: TurnDigestPromptEntry[] = []
  for (const item of request.recentDigests ?? []) {
    const digestSsk = sskByGeneration.get(item.envelope.keyGeneration)
    if (!digestSsk) continue
    const sealedForStep =
      item.stepId !== undefined &&
      isMessageAadFor(item.envelope.aad, {
        streamId: request.streamId,
        messageIds: [item.stepId],
        senderId: request.reply.senderId,
      })
    if (!sealedForStep) {
      logger.warn({ sessionId: request.sessionId }, "Turn digest's seal does not match its step; dropped")
      continue
    }
    try {
      const raw = await openMessageAsString({
        key: digestSsk,
        envelope: item.envelope,
        ciphertext: base64ToBytes(item.ciphertext),
      })
      const digest = parseTurnDigestStepContent(raw)
      if (digest) digestEntries.push({ completedAt: item.completedAt, digest })
    } catch {
      continue
    }
  }
  const digestBlock = formatTurnDigestsForPrompt(digestEntries)

  const summaryCursor = request.summaryCursor ? BigInt(request.summaryCursor) : null
  let priorSummaryText: string | null = null
  let priorSummaryUnreadable = false
  const sealedSummary = request.priorSummary
  if (sealedSummary) {
    const summarySsk = sskByGeneration.get(sealedSummary.envelope.keyGeneration)
    const expectedAad = buildSummaryAad({
      streamId: request.streamId,
      keyGeneration: sealedSummary.envelope.keyGeneration,
    })
    if (!isAadFor(sealedSummary.envelope.aad, expectedAad)) {
      logger.warn({ sessionId: request.sessionId }, "Prior summary's seal does not match this stream; dropped")
      priorSummaryUnreadable = true
    } else if (!summarySsk) {
      priorSummaryUnreadable = true
    } else {
      try {
        priorSummaryText = await openMessageAsString({
          key: summarySsk,
          envelope: sealedSummary.envelope,
          ciphertext: base64ToBytes(sealedSummary.ciphertext),
        })
      } catch {
        priorSummaryText = null
        priorSummaryUnreadable = true
      }
    }
  }
  const memoryBlock = formatConversationMemoryForPrompt(priorSummaryText)

  const usage: UsageAccumulator = deps.usage ?? { promptTokens: 0, completionTokens: 0, cost: 0 }
  const messageIds: string[] = []
  let firstReplyText: string | null = null
  const replyTexts: string[] = []
  const namingInterjections = new Map<string, string>()
  let lastReplyText: string | null = null

  const modelFallback = withModelFallback(
    rawChat,
    [request.model, ...(request.fallbackModels ?? [])],
    () => messageIds.length === 0
  )
  const ai = createEnclaveAI(modelFallback.rawChat, usage)
  const model = request.model as unknown as LanguageModel
  const costContext = { workspaceId: request.workspaceId, sessionId: request.sessionId }

  const traceObserver = new EnclaveTraceObserver({
    streamId: request.streamId,
    replySsk,
    replyKeyGeneration: request.reply.keyGeneration,
    senderId: request.reply.senderId,
    sendStepStarted: onStepStarted,
    sendStep: onStep,
    sendSubstep: onSubstep,
  })

  const digestCollector = new TurnDigestCollector()

  const conversationMessages = [
    ...formatMessagesWithTemporal([...opening, ...opened.map((item) => item.formattable)], formatOptions),
    promptMessage,
  ].filter((message) => message.role === "user")

  const turnTools = buildEnclaveTools({
    ai,
    model,
    modelString: request.model,
    costContext,
    webSearchEngines: tools?.webSearchEngines,
    currentTime: new Date().toISOString(),
    timezone: request.temporal?.timezone,
    allowedCategories: request.allowedToolCategories,
    attachments: { refsById, ciphertextById },
    conversationMessages,
  })

  const toolSections = buildToolPromptSections(turnTools)

  const stableSystem = [request.system, toolSections].filter((block): block is string => Boolean(block)).join("\n\n")
  const volatileSystem =
    [request.systemVolatile, memoryBlock, digestBlock]
      .filter((block): block is string => Boolean(block))
      .join("\n\n") || undefined

  const turnRequest: TurnRequest = {
    delivery: TurnDeliveries.SEALED,
    model,
    modelString: request.model,
    costContext,
    systemPrompt: stableSystem,
    volatileSystemPrompt: volatileSystem,
    messages,
    ...(replayed.length > 0 ? { replayedMessageCount: opening.length + replayed.length } : {}),
    tools: turnTools,
    toolGuardian: encryptedChatGuardian,
    maxTokens: request.maxTokens,
    temperature: request.temperature,
    telemetry: { functionId: "enclave-turn" },
    ...(request.trigger
      ? { initialContext: { messages: [{ ...request.trigger, content: promptText, isTrigger: true }] } }
      : {}),
  }

  const turnSink: TurnSink = {
    repairMessageContent: (content) =>
      repairMessageReferences(
        content,
        "",
        async (_workspaceId, messageIds) =>
          new Map(messageIds.flatMap((id) => (messageRefsById.has(id) ? [[id, messageRefsById.get(id)!]] : [])))
      ),
    commitMessage: async ({ content, sources }) => {
      if (firstReplyText === null) firstReplyText = content
      replyTexts.push(content)
      lastReplyText = content
      const messageId = mintMessageId()
      const sealed = await sealMessage({
        key: replySsk,
        keyGeneration: request.reply.keyGeneration,
        payload: serializeSealedPayload(content, { sources }),
        aad: buildMessageAad({
          streamId: request.streamId,
          messageId,
          senderId: request.reply.senderId,
        }),
      })
      await onMessage({ messageId, ciphertext: bytesToBase64(sealed.ciphertext), envelope: sealed.envelope })
      messageIds.push(messageId)
      return { messageId }
    },
    observers: [traceObserver, digestCollector],
    newMessages: pollNewMessages
      ? buildInterjectionAwareness({
          sskByGeneration,
          refsById,
          streamId: request.streamId,
          sessionId: request.sessionId,
          replySenderId: request.reply.senderId,
          isSealedFor,
          pollNewMessages,
          onOpened: (message) => {
            namingInterjections.set(message.messageId, message.content)
            conversationMessages.push({ role: "user", content: message.content })
            messageRefsById.set(message.messageId, { messageId: message.messageId, streamId: request.streamId })
          },
        })
      : declaredUnsupported("Ariadne can't see mid-turn messages in encrypted scratchpads"),
    ...(abortSignal
      ? {
          toolSignalProvider: () => abortSignal,
          runAbortSignal: abortSignal,
        }
      : {}),
  }

  const loopResult = await new EnclaveTurnDriver({ ai }).runTurn(turnRequest, turnSink)

  if (digestCollector.hasToolWork) {
    try {
      const digest = await generateTurnDigest({
        ai,
        model,
        modelString: request.model,
        context: costContext,
        records: digestCollector.records,
        replyText: lastReplyText ?? undefined,
        telemetry: { functionId: "enclave-turn-digest" },
      })
      if (digest) {
        await traceObserver.emitTurnDigest(JSON.stringify(digest))
      }
    } catch {}
  }

  if (request.naming && firstReplyText && onNamingDecision) {
    try {
      let quietReached = pollNewMessages === undefined
      if (pollNewMessages) {
        let boundary = loopResult.lastProcessedSequence > 0n ? loopResult.lastProcessedSequence : 0n
        for (let poll = 0; poll < 3; poll++) {
          await new Promise((resolve) => setTimeout(resolve, deps.namingQuietMs ?? 5_000))
          const finalRows = await pollNewMessages(boundary)
          if (finalRows.length === 0) {
            quietReached = true
            break
          }
          for (const row of finalRows) {
            const sequence = BigInt(row.sequence)
            if (sequence > boundary) boundary = sequence
            const ssk = sskByGeneration.get(row.envelope.keyGeneration)
            if (!ssk || !isSealedFor(row)) continue
            try {
              const raw = await openMessageAsString({
                key: ssk,
                envelope: row.envelope,
                ciphertext: base64ToBytes(row.ciphertext),
              })
              namingInterjections.set(row.messageId, parseSealedPayload(raw).contentMarkdown)
            } catch {
              continue
            }
          }
        }
      }
      if (!quietReached) throw new Error("Naming quiet window not reached")

      let currentTitle: string | null = null
      if (request.naming.currentSealedTitle) {
        const sealed = request.naming.currentSealedTitle
        const titleSsk = sskByGeneration.get(sealed.envelope.keyGeneration)
        const expectedAad = bytesToBase64(
          buildNameAad({ streamId: request.streamId, keyGeneration: sealed.envelope.keyGeneration })
        )
        if (!titleSsk || sealed.envelope.aad !== expectedAad) throw new Error("Current title wrap unavailable")
        currentTitle = await openMessageAsString({
          key: titleSsk,
          envelope: sealed.envelope,
          ciphertext: base64ToBytes(sealed.ciphertext),
        })
      }
      const context = [
        ...opened.map((item) => `${item.role}: ${item.content}`),
        `user: ${promptText}`,
        ...replyTexts.map((text) => `assistant: ${text}`),
        ...namingInterjections.values().map((text) => `user: ${text}`),
      ].join("\n\n")
      const observedMessageCount =
        request.naming.messageCount + Math.max(0, messageIds.length - 1) + namingInterjections.size
      const effectiveInstruction = advanceNamingInstruction(request.naming, observedMessageCount)
      const evaluated = await evaluateNaming({
        rawChat: modelFallback.rawChat,
        usage,
        model: request.model,
        instruction: effectiveInstruction,
        currentTitle,
        context,
        signal: abortSignal,
      })
      if (evaluated) {
        const observed = {
          confidence: evaluated.confidence,
          observedStateRevision: request.naming.stateRevision,
          observedTitleRevision: request.naming.titleRevision,
          observedMessageCount,
          observedCheckpoint: effectiveInstruction.checkpoint,
        }
        if (evaluated.action === "rename") {
          const sealed = await sealMessage({
            key: replySsk,
            keyGeneration: request.reply.keyGeneration,
            payload: evaluated.title,
            aad: buildNameAad({ streamId: request.streamId, keyGeneration: request.reply.keyGeneration }),
          })
          await onNamingDecision({
            action: "rename",
            ...observed,
            sealedReplacement: { ciphertext: bytesToBase64(sealed.ciphertext), envelope: sealed.envelope },
          })
        } else {
          await onNamingDecision({ action: evaluated.action, ...observed })
        }
      }
    } catch {}
  }

  const outOfContext = [...unreplayed, ...overflow]
  const toFold = summaryCursor === null ? outOfContext : outOfContext.filter((item) => item.sequence > summaryCursor)
  if (toFold.length > 0 && onSealedSummary && !priorSummaryUnreadable) {
    try {
      let summary = priorSummaryText ?? ""
      let foldedThrough = summaryCursor ?? 0n
      let batches = 0
      for (let i = 0; i < toFold.length && batches < ROLLING_SUMMARY_MAX_BATCHES; i += ROLLING_SUMMARY_BATCH_SIZE) {
        const batch = toFold.slice(i, i + ROLLING_SUMMARY_BATCH_SIZE)
        summary = await foldRollingSummary({
          ai,
          model,
          modelString: request.model,
          context: costContext,
          existingSummary: summary,
          newMessages: batch.map(toRollingSummaryMessage),
          telemetry: { functionId: "enclave-rolling-summary" },
        })
        foldedThrough = batch[batch.length - 1].sequence
        batches++
      }
      if (summary) {
        const sealed = await sealMessage({
          key: replySsk,
          keyGeneration: request.reply.keyGeneration,
          payload: summary,
          aad: buildSummaryAad({ streamId: request.streamId, keyGeneration: request.reply.keyGeneration }),
        })
        await onSealedSummary({
          ciphertext: bytesToBase64(sealed.ciphertext),
          envelope: sealed.envelope,
          lastSummarizedSequence: foldedThrough.toString(),
        })
      }
    } catch {}
  }

  const promptSequence = request.prompt.sequence === undefined ? null : BigInt(request.prompt.sequence)
  let sealedTranscript: EnclaveSealedMessage | null = null
  if (!abortSignal?.aborted && request.triggerStreamId && promptSequence !== null) {
    const seenThrough =
      loopResult.lastProcessedSequence > promptSequence ? loopResult.lastProcessedSequence : promptSequence
    sealedTranscript = await sealTurnTranscript({
      rootStreamId: request.streamId,
      streamId: request.triggerStreamId,
      sessionId: request.sessionId,
      keyGeneration: request.reply.keyGeneration,
      key: replySsk,
      input: replayableTranscript(newInput),
      turn: loopResult.transcript,
      meta: { seenThroughSequence: seenThrough.toString(), sentMessageIds: messageIds },
    })
  }

  return {
    messageIds,
    model: modelFallback.activeModel(),
    usage: { promptTokens: usage.promptTokens, completionTokens: usage.completionTokens, cost: usage.cost },
    ...(loopResult.lastProcessedSequence > 0n
      ? { lastProcessedSequence: loopResult.lastProcessedSequence.toString() }
      : {}),
    ...(sealedTranscript ? { sealedTranscript } : {}),
  }
}

const TRANSCRIPT_FORMAT_VERSION = 1
const sealedTranscriptSchema = z.object({
  v: z.literal(TRANSCRIPT_FORMAT_VERSION),
  messages: z.array(modelMessageSchema),
  seenThroughSequence: z.string().regex(/^\d+$/),
  sentMessageIds: z.array(z.string().min(1)),
})
type TranscriptReplayMeta = Pick<z.infer<typeof sealedTranscriptSchema>, "seenThroughSequence" | "sentMessageIds">

async function openPriorTranscripts(params: {
  items: EnclavePriorTranscript[]
  rootStreamId: string
  sessionStreamId: string
  sessionId: string
  sskByGeneration: Map<number, Uint8Array>
}): Promise<ReplaySession[]> {
  const { rootStreamId, sessionStreamId, sskByGeneration } = params
  const sessions: (ReplaySession & { lastSeenSequence: bigint })[] = []
  for (const item of params.items) {
    if (sessions.some((session) => session.id === item.sessionId)) continue
    const drop = (reason: string) =>
      logger.warn(
        { sessionId: params.sessionId, priorSessionId: item.sessionId, reason },
        "Prior transcript dropped; the turn runs without it"
      )
    const ssk = sskByGeneration.get(item.envelope.keyGeneration)
    if (!ssk) {
      drop("no_key")
      continue
    }
    try {
      const expectedAad = buildTranscriptAad({
        rootStreamId,
        streamId: sessionStreamId,
        sessionId: item.sessionId,
        keyGeneration: item.envelope.keyGeneration,
      })
      if (!isAadFor(item.envelope.aad, expectedAad)) {
        drop("wrong_seal")
        continue
      }
      const raw = await openMessageAsString({
        key: ssk,
        envelope: item.envelope,
        ciphertext: base64ToBytes(item.ciphertext),
      })
      const parsed = sealedTranscriptSchema.safeParse(JSON.parse(raw))
      if (!parsed.success) {
        drop("malformed")
        continue
      }
      sessions.push({
        id: item.sessionId,
        lastSeenSequence: BigInt(parsed.data.seenThroughSequence),
        sentMessageIds: parsed.data.sentMessageIds,
        transcript: { messages: parsed.data.messages, sourceStreamIds: [], audienceBrowses: false },
      })
    } catch {
      drop("unreadable")
    }
  }
  return sessions.sort(
    (a, b) => Number(a.lastSeenSequence > b.lastSeenSequence) - Number(a.lastSeenSequence < b.lastSeenSequence)
  )
}
const AES_GCM_TAG_BYTES = 16

async function sealTurnTranscript(params: {
  rootStreamId: string
  streamId: string
  sessionId: string
  keyGeneration: number
  key: Uint8Array
  input: ModelMessage[]
  turn: ModelMessage[]
  meta: TranscriptReplayMeta
}): Promise<EnclaveSealedMessage | null> {
  const { rootStreamId, streamId, sessionId, keyGeneration, input, turn, meta } = params
  const payload = (messages: ModelMessage[]) => JSON.stringify({ v: TRANSCRIPT_FORMAT_VERSION, messages, ...meta })
  const sizes = [...input, ...turn].map((message) => utf8Encode(JSON.stringify(message)).length + 1)
  let sealedBytes = AES_GCM_TAG_BYTES + utf8Encode(payload([])).length + sizes.reduce((sum, size) => sum + size, 0)
  let dropped = 0
  while (sealedBytes > ENCLAVE_TRANSCRIPT_REPLAY_BUDGET_BYTES && dropped < input.length) {
    sealedBytes -= sizes[dropped]
    dropped++
  }
  try {
    const sealed = await sealMessage({
      key: params.key,
      keyGeneration,
      payload: payload([...input.slice(dropped), ...turn]),
      aad: buildTranscriptAad({ rootStreamId, streamId, sessionId, keyGeneration }),
    })
    if (sealed.ciphertext.length > ENCLAVE_TRANSCRIPT_REPLAY_BUDGET_BYTES) {
      logger.warn(
        { sessionId, ciphertextBytes: sealed.ciphertext.length, droppedInputMessages: dropped },
        "Turn transcript exceeds the replay budget; the turn completes without it"
      )
      return null
    }
    if (dropped > 0) {
      logger.warn(
        { sessionId, droppedInputMessages: dropped },
        "Turn transcript dropped its oldest input to fit the replay budget"
      )
    }
    return { ciphertext: bytesToBase64(sealed.ciphertext), envelope: sealed.envelope }
  } catch (err) {
    const errorName = err instanceof Error ? err.name : typeof err
    logger.warn({ sessionId, errorName }, "Turn transcript could not be sealed; the turn completes without it")
    return null
  }
}

interface OpenedMessage {
  role: "user" | "assistant"
  content: string
  attachmentRefs: AttachmentRef[]
  formattable: FormattableMessage
}

interface OpenedHistoryItem extends OpenedMessage {
  sequence: bigint
}

function splitVerbatimWindow(
  opened: OpenedHistoryItem[],
  promptChars: number,
  maxChars: number | undefined
): { kept: OpenedHistoryItem[]; overflow: OpenedHistoryItem[] } {
  if (maxChars === undefined) return { kept: opened, overflow: [] }
  let used = promptChars
  let keptCount = 0
  for (let i = opened.length - 1; i >= 0; i--) {
    const len = opened[i].content.length
    if (used + len > maxChars && keptCount > 0) break
    used += len
    keptCount++
  }
  const cut = opened.length - keptCount
  return { kept: opened.slice(cut), overflow: opened.slice(0, cut) }
}

function toRollingSummaryMessage(item: OpenedHistoryItem): RollingSummaryMessage {
  return { sequence: item.sequence, authorLabel: item.role, content: item.content }
}

type EnclaveUserPart =
  | { type: "text"; text: string }
  | { type: "image"; image: string }
  | { type: "file"; data: string; mediaType: string; filename: string }

async function buildUserContent(
  contentMarkdown: string,
  refs: AttachmentRef[],
  ciphertextById: Map<string, string>
): Promise<string | EnclaveUserPart[]> {
  if (refs.length === 0) return contentMarkdown
  const media: EnclaveUserPart[] = []
  const notes: string[] = []
  for (const ref of refs) {
    const ct = ciphertextById.get(ref.attachmentId)
    if (!ct) {
      notes.push(`[Attachment "${ref.filename}" is unavailable]`)
      continue
    }
    try {
      const bytes = await decryptAttachmentBytes({ ciphertext: base64ToBytes(ct), key: ref.key, iv: ref.iv })
      if (ref.mimeType.startsWith("image/")) {
        media.push({ type: "image", image: `data:${ref.mimeType};base64,${bytesToBase64(bytes)}` })
      } else if (ref.mimeType === "application/pdf") {
        media.push({ type: "file", data: bytesToBase64(bytes), mediaType: ref.mimeType, filename: ref.filename })
      } else {
        const text = decodeUtf8(bytes)
        if (text !== null) {
          notes.push(`Contents of attached file "${ref.filename}":\n\n${text}`)
        } else {
          notes.push(`[Attachment "${ref.filename}" (${ref.mimeType}) is a binary format I can't read directly]`)
        }
      }
    } catch {
      notes.push(`[Attachment "${ref.filename}" could not be decrypted]`)
    }
  }
  const text = [contentMarkdown, ...notes].filter((s) => s.length > 0).join("\n\n")
  if (media.length === 0) return text
  return [{ type: "text", text }, ...media]
}

function withAttachmentNote(contentMarkdown: string, refs: AttachmentRef[]): string {
  if (refs.length === 0) return contentMarkdown
  const note = refs.map((r) => `[Attached: "${r.filename}" (${r.attachmentId})]`).join("\n")
  return contentMarkdown.length > 0 ? `${contentMarkdown}\n\n${note}` : note
}

function buildInterjectionAwareness(params: {
  sskByGeneration: Map<number, Uint8Array>
  refsById: Map<string, AttachmentRef>
  streamId: string
  sessionId: string
  replySenderId: string
  isSealedFor: (row: EnclaveMidTurnMessage) => boolean
  pollNewMessages: (afterSequence: bigint) => Promise<EnclaveMidTurnMessage[]>
  onOpened?: (message: { messageId: string; content: string }) => void
}): NewMessageAwareness {
  const { sskByGeneration, refsById, streamId, sessionId, replySenderId, isSealedFor, pollNewMessages, onOpened } =
    params
  return {
    streamId,
    sessionId,
    personaId: replySenderId,
    lastProcessedSequence: 0n,
    check: async (_streamId, sinceSequence) => {
      let rows: EnclaveMidTurnMessage[]
      try {
        rows = await pollNewMessages(sinceSequence)
      } catch (err) {
        const errorName = err instanceof Error ? err.name : typeof err
        logger.warn({ errorName }, "Interjection poll failed; continuing without mid-turn messages")
        return []
      }
      const infos: NewMessageInfo[] = []
      for (const row of rows) {
        const ssk = sskByGeneration.get(row.envelope.keyGeneration)
        if (!ssk) continue
        if (!isSealedFor(row)) {
          logger.warn(
            { sessionId, sequence: row.sequence },
            "Mid-turn message's seal does not match its metadata; dropped"
          )
          continue
        }
        try {
          const raw = await openMessageAsString({
            key: ssk,
            envelope: row.envelope,
            ciphertext: base64ToBytes(row.ciphertext),
          })
          const { contentMarkdown, attachmentRefs } = parseSealedPayload(raw)
          for (const ref of attachmentRefs) refsById.set(ref.attachmentId, ref)
          onOpened?.({ messageId: row.messageId, content: contentMarkdown })
          infos.push({
            sequence: BigInt(row.sequence),
            messageId: row.messageId,
            changeType: "message_created",
            content: withAttachmentNote(contentMarkdown, attachmentRefs),
            authorId: row.authorId,
            authorName: row.authorName,
            authorType: row.authorType,
            createdAt: row.createdAt,
          })
        } catch {
          continue
        }
      }
      return infos
    },
    updateSequence: async () => {},
    awaitAttachments: async () => {},
  }
}

async function unwrap(keyPair: EnclaveKeyPair, streamId: string, wrap: EnclaveSskWrap): Promise<Uint8Array> {
  return unwrapStreamKey({
    enc: base64ToBytes(wrap.wrapEnc),
    ct: base64ToBytes(wrap.wrapCt),
    recipientPrivateKey: keyPair.privateKey,
    aad: buildWrapAad({ streamId, keyGeneration: wrap.keyGeneration, recipientKeyId: keyPair.keyId }),
  })
}
