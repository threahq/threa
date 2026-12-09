import type {
  EnclaveNamingInstruction,
  EnclaveSessionAssignment,
  EnclaveStreamEnvelope,
  ToolPrivacyPolicy,
} from "@threahq/types"
import type { E2eStream, E2eStreamActor, StreamE2eKeyWrap } from "../../e2e-streams"
import type { Message } from "../../messaging"

export interface PersonaInvokeConfig {
  systemPrompt: string
  systemVolatilePrompt: string
  model: string
  temperature: number | null
  maxTokens: number | null
}

export interface BuildInvokeInputs {
  e2e: E2eStream
  actors: E2eStreamActor[]
  eikKeyId: string
  wraps: StreamE2eKeyWrap[]
  trigger: Message
  triggerAuthorName?: string
  priorMessages: Message[]
  persona: PersonaInvokeConfig
  replySenderId: string
  sessionId: string
  callbackToken: string
  allowedToolCategories: ToolPrivacyPolicy
  attachmentCiphertexts?: { attachmentId: string; ciphertext: string }[]
  naming?: EnclaveNamingInstruction
  recentDigests?: { ciphertext: string; envelope: EnclaveStreamEnvelope; completedAt: string }[]
  maxChars?: number
  priorSummary?: { ciphertext: string; envelope: EnclaveStreamEnvelope }
  summaryCursor?: string
}

export function buildEnclaveSessionAssignment(inputs: BuildInvokeInputs): EnclaveSessionAssignment | null {
  const { e2e, actors, eikKeyId, wraps, trigger, priorMessages, persona } = inputs

  if (!actors.some((a) => a.kind === "enclave")) return null
  if (!trigger.ciphertext || !trigger.envelope) return null

  const enclaveWraps = wraps.filter((w) => w.recipientKind === "enclave")
  const currentGen = e2e.currentKeyGeneration
  const triggerGen = (trigger.envelope as EnclaveStreamEnvelope).keyGeneration
  const hasWrap = (generation: number) =>
    enclaveWraps.some((w) => w.recipientKeyId === eikKeyId && w.keyGeneration === generation)

  if (!hasWrap(currentGen) || !hasWrap(triggerGen)) return null

  const chosenWraps = enclaveWraps
    .filter((w) => w.recipientKeyId === eikKeyId)
    .map((w) => ({ keyGeneration: w.keyGeneration, wrapEnc: w.wrapEnc, wrapCt: w.wrapCt }))

  const history = priorMessages
    .filter((m) => m.ciphertext && m.envelope)
    .map((m) => ({
      ciphertext: m.ciphertext!.toString("base64"),
      envelope: m.envelope as EnclaveStreamEnvelope,
      role: m.authorType === "persona" ? ("assistant" as const) : ("user" as const),
      sequence: m.sequence.toString(),
    }))

  return {
    sessionId: inputs.sessionId,
    callbackToken: inputs.callbackToken,
    workspaceId: e2e.workspaceId,
    streamId: e2e.streamId,
    wraps: chosenWraps,
    history,
    prompt: {
      ciphertext: trigger.ciphertext.toString("base64"),
      envelope: trigger.envelope as EnclaveStreamEnvelope,
    },
    system: persona.systemPrompt,
    ...(persona.systemVolatilePrompt ? { systemVolatile: persona.systemVolatilePrompt } : {}),
    model: persona.model.replace(/^openrouter:/, ""),
    ...(persona.temperature !== null ? { temperature: persona.temperature } : {}),
    ...(persona.maxTokens !== null ? { maxTokens: persona.maxTokens } : {}),
    ...(inputs.allowedToolCategories ? { allowedToolCategories: inputs.allowedToolCategories } : {}),
    ...(inputs.attachmentCiphertexts && inputs.attachmentCiphertexts.length > 0
      ? { attachmentCiphertexts: inputs.attachmentCiphertexts }
      : {}),
    ...(inputs.naming ? { naming: inputs.naming } : {}),
    ...(inputs.recentDigests && inputs.recentDigests.length > 0 ? { recentDigests: inputs.recentDigests } : {}),
    ...(inputs.maxChars !== undefined ? { maxChars: inputs.maxChars } : {}),
    ...(inputs.priorSummary ? { priorSummary: inputs.priorSummary } : {}),
    ...(inputs.summaryCursor !== undefined ? { summaryCursor: inputs.summaryCursor } : {}),
    reply: { keyGeneration: currentGen, senderId: inputs.replySenderId },
    ...(inputs.triggerAuthorName
      ? {
          trigger: {
            messageId: trigger.id,
            authorName: inputs.triggerAuthorName,
            authorType: trigger.authorType,
            createdAt: trigger.createdAt.toISOString(),
          },
        }
      : {}),
  }
}
