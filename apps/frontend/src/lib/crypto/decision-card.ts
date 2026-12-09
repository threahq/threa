import {
  base64ToBytes,
  buildDecisionAad,
  buildDecisionNoteAad,
  bytesToBase64,
  openMessageAsString,
  sealMessage,
  type StreamEnvelope,
} from "@threahq/crypto"
import type { SealedDecisionContent } from "@threahq/types"
import { getE2eSessionState } from "@/stores/e2e-session-store"
import { resolveCurrentStreamKey, resolveStreamKey } from "./stream-key-cache"
import { parseStreamEnvelope, type DecryptMessageOpts } from "./message-envelope"

export interface SealedDecisionWire {
  streamId: string
  decisionId: string
  requesterBotId: string
  ciphertext: string
  envelope: unknown
}

export async function tryOpenSealedDecision(
  payload: SealedDecisionWire,
  opts: DecryptMessageOpts
): Promise<SealedDecisionContent | null> {
  const expected = bytesToBase64(
    buildDecisionAad({
      streamId: payload.streamId,
      decisionId: payload.decisionId,
      requesterBotId: payload.requesterBotId,
    })
  )
  const raw = await openSealed(payload.ciphertext, payload.envelope, expected, opts)
  if (raw === null) return null
  return parseSealedDecisionContent(raw)
}

export async function tryOpenSealedDecisionNote(
  payload: { streamId: string; decisionId: string; decidedBy: string; ciphertext: string; envelope: unknown },
  opts: DecryptMessageOpts
): Promise<string | null> {
  const expected = bytesToBase64(
    buildDecisionNoteAad({
      streamId: payload.streamId,
      decisionId: payload.decisionId,
      decidedBy: payload.decidedBy,
    })
  )
  return openSealed(payload.ciphertext, payload.envelope, expected, opts)
}

export async function sealDecisionNote(input: {
  workspaceId: string
  keyStreamId: string
  streamId: string
  decisionId: string
  decidedBy: string
  note: string
}): Promise<{ ciphertext: string; envelope: StreamEnvelope }> {
  const session = getE2eSessionState(input.workspaceId, input.decidedBy)
  if (session.status !== "unlocked" || !session.privateKey || !session.keyId) {
    throw new Error("Unlock this scratchpad before answering")
  }
  const streamKey = await resolveCurrentStreamKey({
    workspaceId: input.workspaceId,
    streamId: input.keyStreamId,
    recipientKeyId: session.keyId,
    privateKey: session.privateKey,
  })
  if (!streamKey) {
    throw new Error("You don't have access to this encrypted scratchpad's key")
  }
  const { envelope, ciphertext } = await sealMessage({
    key: streamKey.key,
    keyGeneration: streamKey.keyGeneration,
    payload: input.note,
    aad: buildDecisionNoteAad({
      streamId: input.streamId,
      decisionId: input.decisionId,
      decidedBy: input.decidedBy,
    }),
  })
  return { ciphertext: bytesToBase64(ciphertext), envelope }
}

async function openSealed(
  ciphertext: string,
  rawEnvelope: unknown,
  expectedAad: string,
  opts: DecryptMessageOpts
): Promise<string | null> {
  const envelope = parseStreamEnvelope(rawEnvelope)
  if (!envelope || envelope.aad !== expectedAad) return null
  try {
    const ssk = await resolveStreamKey({
      workspaceId: opts.workspaceId,
      streamId: opts.rootStreamId ?? opts.streamId,
      keyGeneration: envelope.keyGeneration,
      recipientKeyId: opts.recipientKeyId,
      privateKey: opts.privateKey,
    })
    if (!ssk) return null
    return await openMessageAsString({ key: ssk, envelope, ciphertext: base64ToBytes(ciphertext) })
  } catch {
    return null
  }
}

function parseSealedDecisionContent(raw: string): SealedDecisionContent | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== "object") return null
  const candidate = parsed as Partial<SealedDecisionContent>
  if (typeof candidate.title !== "string") return null
  if (candidate.bodyMarkdown !== undefined && typeof candidate.bodyMarkdown !== "string") return null
  const labels = candidate.optionLabels
  if (!labels || typeof labels !== "object") return null
  for (const label of Object.values(labels)) {
    if (typeof label !== "string") return null
  }
  return {
    title: candidate.title,
    ...(candidate.bodyMarkdown === undefined ? {} : { bodyMarkdown: candidate.bodyMarkdown }),
    optionLabels: labels as Record<string, string>,
  }
}
