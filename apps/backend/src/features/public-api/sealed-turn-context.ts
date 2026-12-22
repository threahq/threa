import type { InvocationInputUpdateWire, SealedTurnContext, EnclaveStreamEnvelope } from "@threahq/types"
import { toSealedHistory, toSealedThreadOpening, type E2eStream, type StreamE2eKeyWrap } from "../e2e-streams"
import type { Message } from "../messaging"

export interface BuildSealedTurnContextInputs {
  e2e: E2eStream
  bikKeyIds: string[]
  wraps: StreamE2eKeyWrap[]
  trigger: Message
  triggerAuthorName?: string
  priorMessages: Message[]
  threadOpening: Message | null
  replySenderId: string
  callbackToken: string
}

export interface BuildSealedInputUpdateInputs {
  e2e: E2eStream
  bikKeyIds: string[]
  wraps: StreamE2eKeyWrap[]
  trigger: Pick<Message, "ciphertext" | "envelope">
  replySenderId: string
  sourceRevision: number
}

export function selectCoveringKeyId(
  bikKeyIds: string[],
  wraps: StreamE2eKeyWrap[],
  requiredGenerations: Set<number>
): string | null {
  return (
    bikKeyIds.find((keyId) =>
      [...requiredGenerations].every((generation) =>
        wraps.some(
          (wrap) => wrap.recipientKind === "bot" && wrap.recipientKeyId === keyId && wrap.keyGeneration === generation
        )
      )
    ) ?? null
  )
}

function buildSealedInputUpdateForKey(
  inputs: BuildSealedInputUpdateInputs
): { bikKeyId: string; update: Extract<InvocationInputUpdateWire, { delivery: "sealed" }> } | null {
  const { e2e, bikKeyIds, wraps, trigger } = inputs
  if (!trigger.ciphertext || !trigger.envelope) return null
  const triggerGeneration = (trigger.envelope as EnclaveStreamEnvelope).keyGeneration
  const requiredGenerations = new Set([triggerGeneration, e2e.currentKeyGeneration])
  const bikKeyId = selectCoveringKeyId(bikKeyIds, wraps, requiredGenerations)
  if (!bikKeyId) return null
  const chosen = wraps.filter(
    (wrap) =>
      wrap.recipientKind === "bot" && wrap.recipientKeyId === bikKeyId && requiredGenerations.has(wrap.keyGeneration)
  )
  return {
    bikKeyId,
    update: {
      delivery: "sealed",
      sourceRevision: inputs.sourceRevision,
      prompt: {
        ciphertext: trigger.ciphertext.toString("base64"),
        envelope: trigger.envelope as EnclaveStreamEnvelope,
      },
      wraps: chosen.map((wrap) => ({ keyGeneration: wrap.keyGeneration, wrapEnc: wrap.wrapEnc, wrapCt: wrap.wrapCt })),
      reply: { keyGeneration: e2e.currentKeyGeneration, senderId: inputs.replySenderId },
    },
  }
}

export function buildSealedInputUpdate(
  inputs: BuildSealedInputUpdateInputs
): Extract<InvocationInputUpdateWire, { delivery: "sealed" }> | null {
  return buildSealedInputUpdateForKey(inputs)?.update ?? null
}

export function buildSealedTurnContext(inputs: BuildSealedTurnContextInputs): SealedTurnContext | null {
  const { e2e, bikKeyIds, wraps, trigger, priorMessages } = inputs
  const chosen = buildSealedInputUpdateForKey({
    e2e,
    bikKeyIds,
    wraps,
    trigger,
    replySenderId: inputs.replySenderId,
    sourceRevision: 0,
  })
  if (!chosen) return null
  const { bikKeyId, update } = chosen
  const chosenWraps = wraps
    .filter((wrap) => wrap.recipientKind === "bot" && wrap.recipientKeyId === bikKeyId)
    .map((wrap) => ({ keyGeneration: wrap.keyGeneration, wrapEnc: wrap.wrapEnc, wrapCt: wrap.wrapCt }))

  const threadOpening = toSealedThreadOpening(inputs.threadOpening, inputs.replySenderId)

  return {
    callbackToken: inputs.callbackToken,
    wraps: chosenWraps,
    history: toSealedHistory(priorMessages, inputs.replySenderId),
    ...(threadOpening && { threadOpening }),
    prompt: update.prompt,
    reply: update.reply,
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
