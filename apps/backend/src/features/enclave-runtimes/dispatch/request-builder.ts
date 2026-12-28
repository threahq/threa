import {
  ENCLAVE_ASSIGNMENT_MAX_COMPLETION_TOKENS,
  type EnclaveMessageTemporal,
  type EnclaveNamingInstruction,
  type EnclavePriorTranscript,
  type EnclaveSessionAssignment,
  type EnclaveStreamEnvelope,
  type ToolPrivacyPolicy,
} from "@threahq/types"
import { toEnclaveSealedMessage, type E2eStream, type E2eStreamActor, type StreamE2eKeyWrap } from "../../e2e-streams"
import type { Message } from "../../messaging"

export interface PersonaInvokeConfig {
  systemPrompt: string
  systemVolatilePrompt: string
  model: string
  fallbackModels: string[]
  temperature: number | null
  maxTokens: number | null
}

export interface BuildInvokeInputs {
  e2e: E2eStream
  actors: E2eStreamActor[]
  eikKeyId: string
  wraps: StreamE2eKeyWrap[]
  trigger: Message
  triggerStreamId: string
  authorNames: ReadonlyMap<string, string>
  temporal?: EnclaveMessageTemporal
  priorMessages: Message[]
  threadOpening: Message | null
  persona: PersonaInvokeConfig
  replySenderId: string
  sessionId: string
  callbackToken: string
  allowedToolCategories: ToolPrivacyPolicy
  attachmentCiphertexts?: { attachmentId: string; ciphertext: string }[]
  naming?: EnclaveNamingInstruction
  recentDigests?: { ciphertext: string; envelope: EnclaveStreamEnvelope; completedAt: string; stepId: string }[]
  maxChars?: number
  priorSummary?: { ciphertext: string; envelope: EnclaveStreamEnvelope }
  summaryCursor?: string
  priorTranscripts?: EnclavePriorTranscript[]
  deletedMessageIds?: string[]
}

export function buildEnclaveSessionAssignment(inputs: BuildInvokeInputs): EnclaveSessionAssignment | null {
  const { e2e, actors, eikKeyId, wraps, trigger, priorMessages, persona, authorNames } = inputs

  if (!actors.some((a) => a.kind === "enclave")) return null
  const prompt = toEnclaveSealedMessage(trigger, authorNames)
  if (!prompt) return null

  const enclaveWraps = wraps.filter((w) => w.recipientKind === "enclave")
  const currentGen = e2e.currentKeyGeneration
  const triggerGen = prompt.envelope.keyGeneration
  const hasWrap = (generation: number) =>
    enclaveWraps.some((w) => w.recipientKeyId === eikKeyId && w.keyGeneration === generation)

  if (!hasWrap(currentGen) || !hasWrap(triggerGen)) return null

  const chosenWraps = enclaveWraps
    .filter((w) => w.recipientKeyId === eikKeyId)
    .map((w) => ({ keyGeneration: w.keyGeneration, wrapEnc: w.wrapEnc, wrapCt: w.wrapCt }))

  const threadOpening = inputs.threadOpening ? toEnclaveSealedMessage(inputs.threadOpening, authorNames) : undefined
  const history = priorMessages.flatMap((message) => {
    const sealed = toEnclaveSealedMessage(message, authorNames)
    return sealed ? [{ ...sealed, sequence: message.sequence.toString() }] : []
  })

  return {
    sessionId: inputs.sessionId,
    callbackToken: inputs.callbackToken,
    workspaceId: e2e.workspaceId,
    streamId: e2e.streamId,
    triggerStreamId: inputs.triggerStreamId,
    wraps: chosenWraps,
    history,
    ...(threadOpening && { threadOpening }),
    prompt: { ...prompt, sequence: trigger.sequence.toString() },
    ...(inputs.temporal ? { temporal: inputs.temporal } : {}),
    system: persona.systemPrompt,
    ...(persona.systemVolatilePrompt ? { systemVolatile: persona.systemVolatilePrompt } : {}),
    model: persona.model,
    fallbackModels: persona.fallbackModels,
    ...(persona.temperature !== null ? { temperature: persona.temperature } : {}),
    ...(persona.maxTokens !== null
      ? { maxTokens: Math.min(persona.maxTokens, ENCLAVE_ASSIGNMENT_MAX_COMPLETION_TOKENS) }
      : {}),
    ...(inputs.allowedToolCategories ? { allowedToolCategories: inputs.allowedToolCategories } : {}),
    ...(inputs.attachmentCiphertexts && inputs.attachmentCiphertexts.length > 0
      ? { attachmentCiphertexts: inputs.attachmentCiphertexts }
      : {}),
    ...(inputs.naming ? { naming: inputs.naming } : {}),
    ...(inputs.recentDigests && inputs.recentDigests.length > 0 ? { recentDigests: inputs.recentDigests } : {}),
    ...(inputs.maxChars !== undefined ? { maxChars: inputs.maxChars } : {}),
    ...(inputs.priorSummary ? { priorSummary: inputs.priorSummary } : {}),
    ...(inputs.summaryCursor !== undefined ? { summaryCursor: inputs.summaryCursor } : {}),
    ...(inputs.priorTranscripts && inputs.priorTranscripts.length > 0
      ? { priorTranscripts: inputs.priorTranscripts }
      : {}),
    ...(inputs.deletedMessageIds && inputs.deletedMessageIds.length > 0
      ? { deletedMessageIds: inputs.deletedMessageIds }
      : {}),
    reply: { keyGeneration: currentGen, senderId: inputs.replySenderId },
    trigger: {
      messageId: prompt.messageId,
      authorName: prompt.authorName,
      authorType: prompt.authorType,
      createdAt: prompt.createdAt,
    },
  }
}
