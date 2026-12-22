import { ulid } from "ulid"
import type { E2eKeyRecord, E2eKeyring } from "./keyring"
import {
  base64ToBytes,
  buildDecisionAad,
  buildDecisionNoteAad,
  buildMessageAad,
  buildWrapAad,
  bytesToBase64,
  exportPrivateKey,
  exportPublicKey,
  generateKeyPair,
  generateStreamKey,
  importRecipientPrivateKey,
  importRecipientPublicKey,
  openMessageAsString,
  parseSealedPayload,
  sealMessage,
  serializeSealedPayload,
  unwrapStreamKey,
  wrapStreamKey,
  type WebCryptoKey,
  type AttachmentRef,
  type SealedPayloadExtras,
  type StreamEnvelope,
} from "./crypto"

/** Carries the per-claim secret from `sealedContext` on every sealed callback. */
export const THREA_CALLBACK_TOKEN_HEADER = "X-Threa-Callback-Token"

/** The private key never re-exports once loaded. */
export interface BotIdentityKey {
  publicKeyId: string
  publicKeyBase64: string
  privateKey: WebCryptoKey
}

/** One SSK wrap addressed to this bot's BIK (wire shape from the claim's `sealedContext`). */
export interface SealedSskWrap {
  keyGeneration: number
  wrapEnc: string
  wrapCt: string
}

/** One SSK-sealed message: base64 ciphertext + its envelope (wire shape). */
export interface SealedMessageWire {
  ciphertext: string
  envelope: StreamEnvelope
}

/** Sealed work on a claim whose delivery verdict is `sealed`, with SSK wraps addressed to this bot's BIK. Mirrors `@threahq/types`' `SealedTurnContext`. */
export interface SealedTurnContext {
  callbackToken: string
  wraps: SealedSskWrap[]
  history: (SealedMessageWire & { role: "user" | "assistant"; sequence: string })[]
  /** The message the thread opens on. It sits in the parent stream, so it has no sequence of this stream's. */
  threadOpening?: SealedMessageWire & { role: "user" | "assistant" }
  prompt: SealedMessageWire
  reply: { keyGeneration: number; senderId: string }
  trigger?: { messageId: string; authorName: string; authorType: string; createdAt: string }
}

/** Everything a sealed turn needs to seal its replies/steps back under the stream key. */
export interface SealingState {
  /** E2E root stream id — bound into every wrap/message/step AAD. */
  streamId: string
  replyKeyGeneration: number
  replySenderId: string
  /** The recovered SSK for `replyKeyGeneration`; replies and steps seal under it. */
  replySsk: Uint8Array
  callbackToken: string
}

/** One decrypted prior message, oldest→newest. Formatting into a prompt is the harness's job. */
export interface DecryptedHistoryItem {
  role: "user" | "assistant"
  sequence: string
  contentMarkdown: string
  /** Per-file keys for the message's E2E attachments — download + decrypt is the harness's job. */
  attachmentRefs: AttachmentRef[]
}

/** The decrypted message a thread opens on; show it ahead of `history`. */
export type DecryptedThreadOpening = Omit<DecryptedHistoryItem, "sequence">

export interface OpenedSealedTurn {
  promptMarkdown: string
  /** Refs sealed into the trigger message's payload (the files attached to the request itself). */
  promptAttachmentRefs: AttachmentRef[]
  threadOpening?: DecryptedThreadOpening
  history: DecryptedHistoryItem[]
  sealing: SealingState
}

/** The body of a sealed reply or interim message: `msg_…` id in clear, content sealed. */
export interface SealedReplyBody {
  messageId: string
  ciphertext: string
  envelope: StreamEnvelope
}

/** One sealed trace step (the `/sealed-steps` wire shape; `stepId` keys the row, content is ciphertext). */
export interface SealedStepFrame {
  stepId: string
  stepType: string
  messageId?: string
  ciphertext: string
  envelope: StreamEnvelope
  durationMs?: number
}

/** Mint a fresh identity key record: a `bik_…` id and an X25519 keypair, base64. */
export async function mintE2eKeyRecord(): Promise<E2eKeyRecord> {
  const keyPair = await generateKeyPair()
  return {
    keyId: `bik_${ulid()}`,
    publicKey: bytesToBase64(await exportPublicKey(keyPair.publicKey)),
    privateKey: bytesToBase64(await exportPrivateKey(keyPair.privateKey)),
  }
}

/**
 * Imports an {@link E2eKeyring}'s keys for the process. {@link presenceFields} must ride every `bot:hello` and presence
 * update: a heartbeat that omits them unregisters every key.
 */
export class BotKeyring {
  private readonly buildRecords: () => E2eKeyring
  private readonly log: (message: string) => void
  private records: E2eKeyring | undefined
  private cached: BotIdentityKey[] = []
  private queue: Promise<BotIdentityKey[]> = Promise.resolve([])
  private loaded = false

  constructor(opts: { keyring: () => E2eKeyring; log?: (message: string) => void }) {
    this.buildRecords = opts.keyring
    this.log = opts.log ?? ((message) => console.error(message))
  }

  /** The loaded keys, if `ensure()` has resolved. */
  get identities(): BotIdentityKey[] {
    return this.cached
  }

  /** Returns no keys, logged loudly, when the store or WebCrypto fails; the runtime then cannot claim sealed streams. */
  async ensure(): Promise<BotIdentityKey[]> {
    if (this.loaded) return this.cached
    return this.enqueue((keyring) => keyring.ensure())
  }

  /** Plain `ensure()` under the default policy; under the per-stream policy mints this stream's key. */
  async ensureForStream(streamId: string): Promise<BotIdentityKey[]> {
    return this.enqueue((keyring) => keyring.ensureForStream(streamId))
  }

  /** Mints the key if not held yet. Undefined means sealed is unavailable here; never fall back to another key. */
  async identityForStream(streamId: string): Promise<BotIdentityKey | undefined> {
    const identities = await this.ensureForStream(streamId)
    const record = this.records?.forStream(streamId)
    return record ? identities.find((identity) => identity.publicKeyId === record.keyId) : undefined
  }

  /** Stops advertising a revoked stream's key; a no-op except under the per-stream policy. */
  async dropStream(streamId: string): Promise<BotIdentityKey[]> {
    return this.enqueue(async (keyring) => keyring.dropStream(streamId))
  }

  /** The fields to spread into every `bot:hello` and presence body. Empty until `ensure()` resolves. */
  presenceFields(): ReturnType<E2eKeyring["presenceFields"]> {
    return this.records?.presenceFields() ?? {}
  }

  /** Serialized, so interleaved rebuilds never publish a set missing a just-added key. */
  private enqueue(work: (keyring: E2eKeyring) => Promise<E2eKeyRecord[]>): Promise<BotIdentityKey[]> {
    const next = this.queue.then(async () => {
      try {
        this.records ??= this.buildRecords()
        this.cached = await importAll(await work(this.records))
        this.loaded = this.cached.length > 0
      } catch (error) {
        this.log(`Threa sealed: key load/create failed; sealed scratchpads are unavailable: ${String(error)}`)
      }
      return this.cached
    })
    this.queue = next
    return next
  }
}

async function importAll(records: E2eKeyRecord[]): Promise<BotIdentityKey[]> {
  const identities: BotIdentityKey[] = []
  for (const record of records) {
    identities.push({
      publicKeyId: record.keyId,
      publicKeyBase64: record.publicKey,
      privateKey: await importRecipientPrivateKey(base64ToBytes(record.privateKey)),
    })
  }
  return identities
}

function isEnvelope(value: unknown): value is StreamEnvelope {
  if (typeof value !== "object" || value === null) return false
  const v = value as Record<string, unknown>
  return (
    typeof v.v === "number" &&
    typeof v.keyGeneration === "number" &&
    typeof v.iv === "string" &&
    typeof v.aad === "string"
  )
}

function isSealedMessage(value: unknown): value is SealedMessageWire {
  if (typeof value !== "object" || value === null) return false
  const m = value as Record<string, unknown>
  return typeof m.ciphertext === "string" && isEnvelope(m.envelope)
}

/** `undefined` for a malformed context, so the caller can fail the invocation. */
export function parseSealedTurnContext(raw: unknown): SealedTurnContext | undefined {
  if (typeof raw !== "object" || raw === null) return undefined
  const c = raw as Record<string, unknown>
  if (typeof c.callbackToken !== "string" || c.callbackToken.length === 0) return undefined
  if (!Array.isArray(c.wraps)) return undefined
  const wraps: SealedSskWrap[] = []
  for (const wrap of c.wraps) {
    if (typeof wrap !== "object" || wrap === null) return undefined
    const w = wrap as Record<string, unknown>
    if (typeof w.keyGeneration !== "number" || typeof w.wrapEnc !== "string" || typeof w.wrapCt !== "string") {
      return undefined
    }
    wraps.push({ keyGeneration: w.keyGeneration, wrapEnc: w.wrapEnc, wrapCt: w.wrapCt })
  }
  if (!isSealedMessage(c.prompt)) return undefined
  const reply = c.reply as Record<string, unknown> | undefined
  if (!reply || typeof reply.keyGeneration !== "number" || typeof reply.senderId !== "string") return undefined
  const history: SealedTurnContext["history"] = []
  if (c.history !== undefined) {
    if (!Array.isArray(c.history)) return undefined
    for (const item of c.history) {
      if (!isSealedMessage(item)) return undefined
      const h = item as unknown as Record<string, unknown>
      const role = h.role === "assistant" ? "assistant" : "user"
      history.push({
        ciphertext: (item as SealedMessageWire).ciphertext,
        envelope: (item as SealedMessageWire).envelope,
        role,
        sequence: typeof h.sequence === "string" ? h.sequence : "0",
      })
    }
  }
  const trigger = c.trigger as Record<string, unknown> | undefined
  const opening = c.threadOpening as Record<string, unknown> | undefined
  return {
    callbackToken: c.callbackToken,
    wraps,
    history,
    ...(isSealedMessage(opening) && {
      threadOpening: {
        ciphertext: opening.ciphertext,
        envelope: opening.envelope,
        role: opening.role === "assistant" ? ("assistant" as const) : ("user" as const),
      },
    }),
    prompt: c.prompt,
    reply: { keyGeneration: reply.keyGeneration, senderId: reply.senderId },
    ...(trigger &&
    typeof trigger.messageId === "string" &&
    typeof trigger.authorName === "string" &&
    typeof trigger.authorType === "string" &&
    typeof trigger.createdAt === "string"
      ? {
          trigger: {
            messageId: trigger.messageId,
            authorName: trigger.authorName,
            authorType: trigger.authorType,
            createdAt: trigger.createdAt,
          },
        }
      : {}),
  }
}

async function unwrapWithAny(params: {
  wrap: SealedSskWrap
  identities: BotIdentityKey[]
  streamId: string
}): Promise<Uint8Array | undefined> {
  const { wrap, identities, streamId } = params
  for (const identity of identities) {
    try {
      return await unwrapStreamKey({
        enc: base64ToBytes(wrap.wrapEnc),
        ct: base64ToBytes(wrap.wrapCt),
        recipientPrivateKey: identity.privateKey,
        aad: buildWrapAad({ streamId, keyGeneration: wrap.keyGeneration, recipientKeyId: identity.publicKeyId }),
      })
    } catch {
      continue
    }
  }
  return undefined
}

/**
 * `streamId` is the E2E root stream. Unopenable wraps and history rows are skipped.
 * @throws when no wrap covers the prompt's or the reply's key generation.
 */
export async function openSealedTurnContext(params: {
  sealed: SealedTurnContext
  identities: BotIdentityKey[]
  streamId: string
}): Promise<OpenedSealedTurn> {
  const { sealed, identities, streamId } = params
  const sskByGeneration = new Map<number, Uint8Array>()
  for (const wrap of sealed.wraps) {
    const ssk = await unwrapWithAny({ wrap, identities, streamId })
    if (ssk) sskByGeneration.set(wrap.keyGeneration, ssk)
  }

  const promptSsk = sskByGeneration.get(sealed.prompt.envelope.keyGeneration)
  if (!promptSsk) throw new Error("Sealed claim: no SSK wrap for the prompt's key generation")
  const promptRaw = await openMessageAsString({
    key: promptSsk,
    envelope: sealed.prompt.envelope,
    ciphertext: base64ToBytes(sealed.prompt.ciphertext),
  })
  const promptPayload = parseSealedPayload(promptRaw)

  const replySsk = sskByGeneration.get(sealed.reply.keyGeneration)
  if (!replySsk) throw new Error("Sealed claim: no SSK wrap for the reply's key generation")

  const openRow = async (item: SealedMessageWire & { role: "user" | "assistant" }) => {
    const ssk = sskByGeneration.get(item.envelope.keyGeneration)
    if (!ssk) return undefined
    try {
      const raw = await openMessageAsString({
        key: ssk,
        envelope: item.envelope,
        ciphertext: base64ToBytes(item.ciphertext),
      })
      const payload = parseSealedPayload(raw)
      return { role: item.role, contentMarkdown: payload.contentMarkdown, attachmentRefs: payload.attachmentRefs }
    } catch {
      return undefined
    }
  }

  const history: DecryptedHistoryItem[] = []
  for (const item of sealed.history) {
    const row = await openRow(item)
    if (row) history.push({ ...row, sequence: item.sequence })
  }
  const threadOpening = sealed.threadOpening && (await openRow(sealed.threadOpening))

  return {
    promptMarkdown: promptPayload.contentMarkdown,
    promptAttachmentRefs: promptPayload.attachmentRefs,
    ...(threadOpening && { threadOpening }),
    history,
    sealing: {
      streamId,
      replyKeyGeneration: sealed.reply.keyGeneration,
      replySenderId: sealed.reply.senderId,
      replySsk,
      callbackToken: sealed.callbackToken,
    },
  }
}

/** Bound to a fresh `msg_…` id; the body of a sealed `/complete` reply or `/sealed-messages` post. */
export async function sealReply(
  sealing: SealingState,
  markdown: string,
  extras?: SealedPayloadExtras
): Promise<SealedReplyBody> {
  const messageId = `msg_${ulid()}`
  const sealed = await sealMessage({
    key: sealing.replySsk,
    keyGeneration: sealing.replyKeyGeneration,
    payload: serializeSealedPayload(markdown, extras),
    aad: buildMessageAad({ streamId: sealing.streamId, messageId, senderId: sealing.replySenderId }),
  })
  return { messageId, ciphertext: bytesToBase64(sealed.ciphertext), envelope: sealed.envelope }
}

/** Bound to a fresh `step_…` id. Content is sealed as given; clamping oversized output is the caller's job. */
export async function sealStep(
  sealing: SealingState,
  stepType: string,
  content: string,
  opts?: { durationMs?: number }
): Promise<SealedStepFrame> {
  const stepId = `step_${ulid()}`
  const sealed = await sealMessage({
    key: sealing.replySsk,
    keyGeneration: sealing.replyKeyGeneration,
    payload: serializeSealedPayload(content),
    aad: buildMessageAad({ streamId: sealing.streamId, messageId: stepId, senderId: sealing.replySenderId }),
  })
  return {
    stepId,
    stepType,
    ciphertext: bytesToBase64(sealed.ciphertext),
    envelope: sealed.envelope,
    ...(opts?.durationMs !== undefined ? { durationMs: opts.durationMs } : {}),
  }
}

/** The words a sealed decision card carries; the wire row holds placeholders in their place. */
export interface SealedDecisionContent {
  title: string
  bodyMarkdown?: string
  /** Option id → the label to show on its button. Ids and tones stay in the clear. */
  optionLabels: Record<string, string>
}

/** The sealed half of a decision card, with the id its AAD is bound to. */
export interface SealedDecisionCard {
  decisionId: string
  ciphertext: string
  envelope: StreamEnvelope
}

/**
 * Bound to a fresh `dreq_…` id. `card.streamId` is the stream posted to, which on a thread is not
 * `sealing.streamId`; the server refuses a card sealed to another stream.
 */
export async function sealDecision(
  sealing: SealingState,
  card: { streamId: string; requesterBotId: string },
  content: SealedDecisionContent
): Promise<SealedDecisionCard> {
  const decisionId = `dreq_${ulid()}`
  const sealed = await sealMessage({
    key: sealing.replySsk,
    keyGeneration: sealing.replyKeyGeneration,
    payload: JSON.stringify(content),
    aad: buildDecisionAad({ streamId: card.streamId, decisionId, requesterBotId: card.requesterBotId }),
  })
  return { decisionId, ciphertext: bytesToBase64(sealed.ciphertext), envelope: sealed.envelope }
}

/** Null when the envelope names another slot or a key generation this turn does not hold. */
export async function openSealedDecisionNote(
  sealing: SealingState,
  note: { streamId: string; decisionId: string; decidedBy: string; ciphertext: string; envelope: StreamEnvelope }
): Promise<string | null> {
  const expected = bytesToBase64(
    buildDecisionNoteAad({
      streamId: note.streamId,
      decisionId: note.decisionId,
      decidedBy: note.decidedBy,
    })
  )
  if (note.envelope.aad !== expected) return null
  if (note.envelope.keyGeneration !== sealing.replyKeyGeneration) return null
  try {
    return await openMessageAsString({
      key: sealing.replySsk,
      envelope: note.envelope,
      ciphertext: base64ToBytes(note.ciphertext),
    })
  } catch {
    return null
  }
}

/** Error text for a sealed `/fail`: class name only, never the message — it could echo decrypted content. */
export function scrubSealedError(error: unknown): string {
  return error instanceof Error ? error.name || "Error" : "Error"
}

/** Seals a session-control command's ack on an E2E scratchpad. Absent when the bot can't seal; close the command silently then. */
export interface SealedAckContext {
  wraps: SealedSskWrap[]
  reply: { keyGeneration: number; senderId: string }
}

/** Validate a claim's `sealedAck` field (untyped JSON at the harness boundary). */
export function parseSealedAckContext(raw: unknown): SealedAckContext | undefined {
  if (typeof raw !== "object" || raw === null) return undefined
  const c = raw as Record<string, unknown>
  if (!Array.isArray(c.wraps)) return undefined
  const wraps: SealedSskWrap[] = []
  for (const wrap of c.wraps) {
    if (typeof wrap !== "object" || wrap === null) return undefined
    const w = wrap as Record<string, unknown>
    if (typeof w.keyGeneration !== "number" || typeof w.wrapEnc !== "string" || typeof w.wrapCt !== "string") {
      return undefined
    }
    wraps.push({ keyGeneration: w.keyGeneration, wrapEnc: w.wrapEnc, wrapCt: w.wrapCt })
  }
  const reply = c.reply as Record<string, unknown> | undefined
  if (!reply || typeof reply.keyGeneration !== "number" || typeof reply.senderId !== "string") return undefined
  return { wraps, reply: { keyGeneration: reply.keyGeneration, senderId: reply.senderId } }
}

/**
 * The returned `callbackToken` is empty: the ack authorizes with the claim token on `/complete`.
 * @throws when no wrap covers the reply generation.
 */
export async function openSealedAck(params: {
  ack: SealedAckContext
  identities: BotIdentityKey[]
  streamId: string
}): Promise<SealingState> {
  const { ack, identities, streamId } = params
  let replySsk: Uint8Array | undefined
  for (const wrap of ack.wraps) {
    if (wrap.keyGeneration !== ack.reply.keyGeneration) continue
    replySsk = await unwrapWithAny({ wrap, identities, streamId })
    if (replySsk) break
  }
  if (!replySsk) throw new Error("Sealed ack: no SSK wrap for the reply's key generation")
  return {
    streamId,
    replyKeyGeneration: ack.reply.keyGeneration,
    replySenderId: ack.reply.senderId,
    replySsk,
    callbackToken: "",
  }
}

/** One recipient a freshly-minted stream key is wrapped to. */
export interface ProvisionRecipient {
  recipientKind: "user" | "bot"
  /** UIK/BIK key id — the AAD binds the wrap to this slot. */
  recipientKeyId: string
  /** Base64 raw X25519 public key. */
  publicKeyBase64: string
}

export interface ProvisionedWrap {
  recipientKind: "user" | "bot"
  recipientKeyId: string
  wrapEnc: string
  wrapCt: string
}

/** Mints a generation-0 stream key wrapped to each recipient. Do not persist the returned SSK; turns recover it from claim wraps. */
export async function mintStreamKeyWraps(params: {
  streamId: string
  keyGeneration: number
  recipients: ProvisionRecipient[]
}): Promise<{ wraps: ProvisionedWrap[] }> {
  const ssk = generateStreamKey()
  const wraps: ProvisionedWrap[] = []
  for (const recipient of params.recipients) {
    const publicKey = await importRecipientPublicKey(base64ToBytes(recipient.publicKeyBase64))
    const wrapped = await wrapStreamKey({
      key: ssk,
      recipientPublicKey: publicKey,
      aad: buildWrapAad({
        streamId: params.streamId,
        keyGeneration: params.keyGeneration,
        recipientKeyId: recipient.recipientKeyId,
      }),
    })
    wraps.push({
      recipientKind: recipient.recipientKind,
      recipientKeyId: recipient.recipientKeyId,
      wrapEnc: bytesToBase64(wrapped.enc),
      wrapCt: bytesToBase64(wrapped.ct),
    })
  }
  return { wraps }
}
