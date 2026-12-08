import { afterEach, describe, expect, spyOn, test } from "bun:test"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Aes256Gcm, CipherSuite, HkdfSha256 } from "@hpke/core"
import { DhkemX25519HkdfSha256 } from "@hpke/dhkem-x25519"
import {
  base64ToBytes,
  buildMessageAad,
  buildWrapAad,
  bytesToBase64,
  decryptAttachmentBytes,
  encryptAttachmentBytes,
  openMessageAsString,
  parseSealedPayload,
  sealMessage,
  serializeSealedPayload,
  type AttachmentRef,
  type BotRuntimeTransport,
  type E2eKeyScope,
  type InvocationInputUpdate,
  type ObserveClaimParams,
  type SealedPayloadExtras,
  type SealedReplyBody,
  type SealedStepFrame,
  type StreamEnvelope,
} from "@threahq/bot-runtime-client"
import { RemoteSession, type RemoteSessionDelegate, type RuntimeDescriptor } from "./session"
import type { RemoteSessionConfig } from "./identity"
import { type ClaimedInvocation, type ThreaClient } from "./client"
import { fireIdleTimeout, gate } from "./session.test-support"

// End-to-end sealed session behavior with REAL crypto: an "owner" wraps a
// stream key to the session's BIK and seals a trigger; the session must open
// it, deliver decrypted content to the runtime, and seal everything it posts
// back (steps, interims, replies, timeout notes) so the owner's key opens it —
// with zero plaintext writes along the way.

const ROOT_STREAM = "stream_root"
const BOT_SENDER = "bot_1"

const RUNTIME: RuntimeDescriptor = {
  kind: "test-runtime",
  busyStatusText: "Working…",
  forwardedNote: "Forwarded to the runtime.",
  shutdownErrorMessage: "Test runtime shut down",
}

const ownerSuite = new CipherSuite({
  kem: new DhkemX25519HkdfSha256(),
  kdf: new HkdfSha256(),
  aead: new Aes256Gcm(),
})

const tempDirs: string[] = []
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function makeConfig(dir: string): RemoteSessionConfig {
  return {
    baseUrl: "https://app.threa.io",
    workspaceId: "ws_1",
    apiKey: "threa_bk_test",
    displayName: "Test Runtime - test",
    instanceId: "rt-test",
    runtimeSessionId: "rts-test",
    permissionRelay: false,
    pollMs: 3000,
    idleTimeoutMs: 3_600_000,
    sealedFullTrace: true,
    traceMode: "headline",
    keyScope: "host",
    keyStore: "file",
    keyDir: dir,
    bikPath: join(dir, "bik.json"),
  }
}

interface FakeCalls {
  fail: Array<{ id: string; body: Record<string, unknown> }>
  complete: Array<{ id: string; body: Record<string, unknown> }>
  sendMessage: Array<{ streamId: string; body: Record<string, unknown> }>
  invocationMessages: Array<{ id: string; body: Record<string, unknown> }>
  sealedMessages: Array<{ id: string; callbackToken: string; body: SealedReplyBody }>
  completeSealed: Array<{ id: string; callbackToken: string; body: Record<string, unknown> }>
  sealedSteps: Array<{ id: string; callbackToken: string; frames: SealedStepFrame[] }>
  plainSteps: Array<{ id: string }>
}

/**
 * A session over a fake client/transport whose claim() shifts from `queue` —
 * push a sealed claim in AFTER building it against the session's BIK.
 */
function makeSealedSession(delegate: Partial<RemoteSessionDelegate> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "sealed-session-"))
  tempDirs.push(dir)
  const queue: Array<ClaimedInvocation | null> = []
  const calls: FakeCalls = {
    fail: [],
    complete: [],
    sendMessage: [],
    invocationMessages: [],
    sealedMessages: [],
    completeSealed: [],
    sealedSteps: [],
    plainSteps: [],
  }
  // Every upload a sealed turn makes: it must be ciphertext-only, e2e-flagged,
  // under the placeholder filename — the assertions read these captures.
  const uploads: Array<{ filename: string; type: string; e2e: unknown; bytes: Uint8Array }> = []
  // Every sealed completion ATTEMPT, failures included — a retry must re-send
  // the same body, which only the attempt log can show.
  const completeSealedAttempts: Array<{ id: string; callbackToken: string; body: Record<string, unknown> }> = []
  const sealedMessageAttempts: SealedReplyBody[] = []
  // Fault injection for the sealed-messages POST, plus a hook that runs while an
  // attachment upload is in flight (retry- and race-path tests).
  const control: {
    failNextSealedMessage: number
    failNextCompleteSealed: number
    onUpload?: () => Promise<void>
    onSealedMessage?: () => Promise<void>
    onCompleteSealed?: () => Promise<void>
    nextSealedMessageError?: unknown
  } = { failNextSealedMessage: 0, failNextCompleteSealed: 0 }
  const client = {
    claim: async () => queue.shift() ?? null,
    fail: async (id: string, body: Record<string, unknown>) => {
      calls.fail.push({ id, body })
    },
    complete: async (id: string, body: Record<string, unknown>) => {
      calls.complete.push({ id, body })
    },
    sendMessage: async (streamId: string, body: Record<string, unknown>) => {
      calls.sendMessage.push({ streamId, body })
    },
    sendInvocationMessage: async (id: string, body: Record<string, unknown>) => {
      calls.invocationMessages.push({ id, body })
    },
    sendSealedMessage: async (id: string, callbackToken: string, body: SealedReplyBody) => {
      sealedMessageAttempts.push(body)
      await control.onSealedMessage?.()
      if (control.nextSealedMessageError !== undefined) {
        const error = control.nextSealedMessageError
        control.nextSealedMessageError = undefined
        throw error
      }
      if (control.failNextSealedMessage > 0) {
        control.failNextSealedMessage -= 1
        throw new Error("simulated sealed-message POST failure")
      }
      calls.sealedMessages.push({ id, callbackToken, body })
    },
    completeSealed: async (id: string, callbackToken: string, body: Record<string, unknown>) => {
      completeSealedAttempts.push({ id, callbackToken, body })
      await control.onCompleteSealed?.()
      if (control.failNextCompleteSealed > 0) {
        control.failNextCompleteSealed -= 1
        throw new Error("simulated sealed-completion POST failure")
      }
      calls.completeSealed.push({ id, callbackToken, body })
    },
    uploadAttachment: async (form: FormData) => {
      await control.onUpload?.()
      const file = form.get("file") as Blob & { name?: string }
      uploads.push({
        filename: file.name ?? "",
        type: file.type,
        e2e: form.get("e2e"),
        bytes: new Uint8Array(await file.arrayBuffer()),
      })
      if (uploads[uploads.length - 1]!.e2e !== "true") {
        throw new Error("unexpected plaintext upload on a sealed turn")
      }
      return {
        id: `att_up_${uploads.length}`,
        filename: "encrypted",
        mimeType: "application/octet-stream",
        sizeBytes: 1,
      }
    },
    getAttachmentDownloadUrl: async (id: string) => `https://signed.example/${id}`,
    listStreamMessages: async () => {
      throw new Error("unexpected plaintext message fetch on a sealed turn")
    },
  }
  const observations = new Map<
    string,
    {
      params: ObserveClaimParams
      unregistered: boolean
      asyncUpdate(update: InvocationInputUpdate, signal?: AbortSignal): Promise<"applied" | "restart-required">
      asyncCancel(): Promise<void>
    }
  >()
  const transport = {
    connect: async () => {},
    disconnect: () => {},
    socketConnected: false,
    sendHello: () => {},
    recordSteps: async (id: string) => {
      calls.plainSteps.push({ id })
      return true
    },
    recordSealedSteps: async (id: string, callbackToken: string, frames: SealedStepFrame[]) => {
      calls.sealedSteps.push({ id, callbackToken, frames })
      return true
    },
    observeClaim: (params: ObserveClaimParams) => {
      const record = {
        params,
        unregistered: false,
        async asyncUpdate(update: InvocationInputUpdate, signal = new AbortController().signal) {
          return await params.callbacks.onInputUpdated(update, signal)
        },
        async asyncCancel() {
          await params.callbacks.onCancelled()
        },
      }
      observations.set(params.invocationId, record)
      return {
        sync: async () => {},
        unregister: () => {
          record.unregistered = true
        },
        dispose: () => {},
      }
    },
    updatePresence: async () => {},
  }
  const session = new RemoteSession({
    config: makeConfig(dir),
    client: client as unknown as ThreaClient,
    delegate: { deliverTurn: async () => {}, ...delegate },
    runtime: RUNTIME,
    transport: transport as unknown as BotRuntimeTransport,
  })
  return { session, calls, queue, uploads, control, completeSealedAttempts, sealedMessageAttempts, observations }
}

/** The owner's half of the ceremony: wrap a fresh SSK to the session's BIK and seal trigger + history under it. */
async function ownerBuildsSealedClaim(
  session: RemoteSession,
  overrides: Partial<ClaimedInvocation> = {},
  promptExtras?: SealedPayloadExtras
) {
  const [bik] = await (session as any).bik.ensure()
  if (!bik) throw new Error("no key")
  const ssk = new Uint8Array(32)
  crypto.getRandomValues(ssk)
  const raw = base64ToBytes(bik.publicKeyBase64)
  const recipient = await ownerSuite.kem.deserializePublicKey(
    raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength)
  )
  const wrapped = await ownerSuite.seal(
    { recipientPublicKey: recipient },
    ssk,
    buildWrapAad({ streamId: ROOT_STREAM, keyGeneration: 1, recipientKeyId: bik.publicKeyId })
  )
  const sealFor = async (messageId: string, senderId: string, markdown: string, extras?: SealedPayloadExtras) => {
    const sealed = await sealMessage({
      key: ssk,
      keyGeneration: 1,
      payload: serializeSealedPayload(markdown, extras),
      aad: buildMessageAad({ streamId: ROOT_STREAM, messageId, senderId }),
    })
    return { ciphertext: bytesToBase64(sealed.ciphertext), envelope: sealed.envelope }
  }
  const invocation: ClaimedInvocation = {
    id: "binv_sealed",
    workspaceId: "ws_1",
    rootStreamId: ROOT_STREAM,
    activeStreamId: ROOT_STREAM,
    sourceMessageId: "msg_trigger",
    sourceRevision: 1,
    responseStreamId: ROOT_STREAM,
    actor: { type: "bot", id: BOT_SENDER, slug: "claude" },
    trigger: "active-scratchpad",
    requiredCapability: "active-scratchpad",
    promptMarkdown: "[encrypted]",
    authorUserId: "user_1",
    mentionedActorSlugs: [],
    claimToken: "cbtok",
    claimExpiresAt: "2026-07-03T00:00:00.000Z",
    runtimeSessionId: "rts-test",
    metadata: {},
    sealedContext: {
      callbackToken: "cbtok",
      wraps: [
        {
          keyGeneration: 1,
          wrapEnc: bytesToBase64(new Uint8Array(wrapped.enc)),
          wrapCt: bytesToBase64(new Uint8Array(wrapped.ct)),
        },
      ],
      history: [{ ...(await sealFor("msg_h1", "user_1", "earlier note")), role: "user", sequence: "5" }],
      prompt: await sealFor("msg_trigger", "user_1", "Please refactor the auth module", promptExtras),
      reply: { keyGeneration: 1, senderId: BOT_SENDER },
    },
    ...overrides,
  }
  const openSealedPayload = async (body: { ciphertext: string; envelope: StreamEnvelope }) =>
    parseSealedPayload(
      await openMessageAsString({ key: ssk, envelope: body.envelope, ciphertext: base64ToBytes(body.ciphertext) })
    )
  const openSealed = async (body: { ciphertext: string; envelope: StreamEnvelope }) =>
    (await openSealedPayload(body)).contentMarkdown
  return { invocation, openSealed, openSealedPayload }
}

const drain = (session: RemoteSession) => (session as any).claimDrain() as Promise<void>

async function startSealedTurn(delegate: Partial<RemoteSessionDelegate> = {}, promptExtras?: SealedPayloadExtras) {
  const made = makeSealedSession(delegate)
  const { invocation, openSealed, openSealedPayload } = await ownerBuildsSealedClaim(made.session, {}, promptExtras)
  made.queue.push(invocation)
  await drain(made.session)
  return { ...made, openSealed, openSealedPayload }
}

function sealedUpdate(replySsk: Uint8Array, overrides: Partial<InvocationInputUpdate> = {}): InvocationInputUpdate {
  return {
    sourceRevision: 2,
    delivery: "sealed",
    promptMarkdown: "updated",
    attachmentRefs: [],
    sealing: {
      streamId: ROOT_STREAM,
      replyKeyGeneration: 2,
      replySenderId: BOT_SENDER,
      replySsk,
      callbackToken: "cbtok",
    },
    ...overrides,
  }
}

describe("sealed claim hydration + delivery", () => {
  test("decrypts the trigger + history, seals the forwarded step, never fetches plaintext", async () => {
    const delivered: string[] = []
    const { calls, openSealed } = await startSealedTurn({
      deliverTurn: async (turn) => {
        delivered.push(turn.content)
      },
    })

    expect(delivered).toHaveLength(1)
    expect(delivered[0]).toContain("Please refactor the auth module")
    expect(delivered[0]).toContain("earlier note")
    // The forwarded note went out sealed, and nothing plaintext moved.
    expect(calls.sealedSteps).toHaveLength(1)
    expect(calls.plainSteps).toHaveLength(0)
    expect(await openSealed(calls.sealedSteps[0]!.frames[0]!)).toBe("Forwarded to the runtime.")
    expect([...calls.sendMessage, ...calls.invocationMessages]).toHaveLength(0)
    expect(calls.complete).toHaveLength(0)
  })

  test("should open a sealed claim against the root's key when the turn answers in a thread", async () => {
    const delivered: string[] = []
    const made = makeSealedSession({
      deliverTurn: async (turn) => {
        delivered.push(turn.content)
      },
    })
    const { invocation } = await ownerBuildsSealedClaim(made.session, {
      activeStreamId: "stream_thread",
      responseStreamId: "stream_thread",
    })
    made.queue.push(invocation)

    await drain(made.session)

    expect({
      opened: delivered.map((content) => content.includes("Please refactor the auth module")),
      failed: made.calls.fail,
    }).toEqual({ opened: [true], failed: [] })
  })

  test("inbound refs on the trigger download, decrypt, and land in the turn manifest", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "sealed-inbound-"))
    tempDirs.push(cwd)
    const plaintext = new TextEncoder().encode("the secret spec")
    const encrypted = await encryptAttachmentBytes(plaintext)
    const ref: AttachmentRef = {
      attachmentId: "att_in_1",
      key: encrypted.key,
      iv: encrypted.iv,
      filename: "spec.md",
      mimeType: "text/markdown",
      sizeBytes: plaintext.length,
    }
    const delivered: string[] = []
    const cwdSpy = spyOn(process, "cwd").mockReturnValue(cwd)
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(
      (async () => new Response(encrypted.ciphertext)) as unknown as typeof fetch
    )
    try {
      await startSealedTurn(
        {
          deliverTurn: async (turn) => {
            delivered.push(turn.content)
          },
        },
        { attachmentRefs: [ref] }
      )
    } finally {
      cwdSpy.mockRestore()
      fetchSpy.mockRestore()
    }

    expect(delivered).toHaveLength(1)
    const localPath = join(cwd, ".threa-attachments", "binv_sealed", "att_in_1", "spec.md")
    expect(delivered[0]).toContain("spec.md (text/markdown, 15 bytes)")
    expect(delivered[0]).toContain("[attached to the message you just received]")
    expect(new TextDecoder().decode(readFileSync(localPath))).toBe("the secret spec")
  })

  test("a sealed message for the running stream is steered in decrypted, with its own attachment", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "sealed-steer-"))
    tempDirs.push(cwd)
    const plaintext = new TextEncoder().encode("the secret spec")
    const encrypted = await encryptAttachmentBytes(plaintext)
    const ref: AttachmentRef = {
      attachmentId: "att_in_1",
      key: encrypted.key,
      iv: encrypted.iv,
      filename: "spec.md",
      mimeType: "text/markdown",
      sizeBytes: plaintext.length,
    }
    const steered: string[] = []
    const cwdSpy = spyOn(process, "cwd").mockReturnValue(cwd)
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(
      (async () => new Response(encrypted.ciphertext)) as unknown as typeof fetch
    )
    try {
      const made = await startSealedTurn({
        sessionControl: {
          commands: ["stop"],
          interrupt: () => true,
          steer: async (text) => {
            steered.push(text)
            return true
          },
          runCommand: async () => ({ ok: true, message: "ok" }),
        },
      })
      const { invocation } = await ownerBuildsSealedClaim(
        made.session,
        { id: "binv_sealed_2" },
        { attachmentRefs: [ref] }
      )
      // The busy session-control claim finds nothing; the running-turn claim takes the message.
      made.queue.push(null, invocation)
      await drain(made.session)

      expect(steered).toEqual([
        [
          "Please refactor the auth module",
          "",
          "Attachments saved into this session's working directory — read them from these paths:",
          `- spec.md (text/markdown, 15 bytes) → ${join(cwd, ".threa-attachments", "binv_sealed_2", "att_in_1", "spec.md")} [attached to the message you just received]`,
        ].join("\n"),
      ])
      await made.session.shutdown()
    } finally {
      cwdSpy.mockRestore()
      fetchSpy.mockRestore()
    }
  })

  test("a live sealed update replaces attachment refs, sealing generation, and completion revision before steering", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "sealed-update-"))
    tempDirs.push(cwd)
    const attachmentPlaintext = new TextEncoder().encode("updated secret")
    const encryptedAttachment = await encryptAttachmentBytes(attachmentPlaintext)
    const ref: AttachmentRef = {
      attachmentId: "att_update",
      key: encryptedAttachment.key,
      iv: encryptedAttachment.iv,
      filename: "updated.md",
      mimeType: "text/markdown",
      sizeBytes: attachmentPlaintext.length,
    }
    const nextSsk = new Uint8Array(32)
    crypto.getRandomValues(nextSsk)
    const steered: string[] = []
    const cwdSpy = spyOn(process, "cwd").mockReturnValue(cwd)
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(
      (async () => new Response(encryptedAttachment.ciphertext)) as unknown as typeof fetch
    )
    try {
      const made = await startSealedTurn({
        sessionControl: {
          commands: ["stop"],
          interrupt: () => true,
          steer: async (text) => {
            steered.push(text)
            return true
          },
          runCommand: async () => ({ ok: true, message: "ok" }),
        },
      })
      const observed = made.observations.get("binv_sealed")!
      expect(
        await observed.asyncUpdate(
          sealedUpdate(nextSsk, { promptMarkdown: "Use the updated secret", attachmentRefs: [ref] })
        )
      ).toBe("applied")
      expect(steered).toHaveLength(1)
      expect(steered[0]).toContain("Use the updated secret")
      expect(steered[0]).toContain("updated.md")
      expect(
        new TextDecoder().decode(
          readFileSync(join(cwd, ".threa-attachments", "binv_sealed", "att_update", "updated.md"))
        )
      ).toBe("updated secret")

      await made.session.recordSteps("binv_sealed", [{ stepType: "thinking", content: "new generation step" }])
      const frame = made.calls.sealedSteps.at(-1)!.frames[0]!
      expect(frame.envelope.keyGeneration).toBe(2)
      expect(
        parseSealedPayload(
          await openMessageAsString({
            key: nextSsk,
            envelope: frame.envelope,
            ciphertext: base64ToBytes(frame.ciphertext),
          })
        ).contentMarkdown
      ).toBe("new generation step")

      expect((await made.session.reply("binv_sealed", "updated answer")).ok).toBe(true)
      const completion = made.calls.completeSealed.at(-1)!
      expect(completion.body.sourceRevision).toBe(2)
      const reply = completion.body.reply as SealedReplyBody
      expect(
        parseSealedPayload(
          await openMessageAsString({
            key: nextSsk,
            envelope: reply.envelope,
            ciphertext: base64ToBytes(reply.ciphertext),
          })
        ).contentMarkdown
      ).toBe("updated answer")
      expect(observed.unregistered).toBe(true)
    } finally {
      cwdSpy.mockRestore()
      fetchSpy.mockRestore()
    }
  })

  test("a malformed sealedContext fails the invocation with a scrubbed reason", async () => {
    const delivered: string[] = []
    const made = makeSealedSession({
      deliverTurn: async (turn) => {
        delivered.push(turn.content)
      },
    })
    const { invocation } = await ownerBuildsSealedClaim(made.session)
    made.queue.push({ ...invocation, sealedContext: { nonsense: true } })

    await drain(made.session)

    expect({ delivered, failures: made.calls.fail.map((call) => call.body.errorMessage) }).toEqual({
      delivered: [],
      failures: ["Sealed turn failed: malformed sealedContext"],
    })
  })
})

describe("sealed output paths", () => {
  test("reply seals the final markdown to /sealed-complete (owner key opens it)", async () => {
    const { session, calls, openSealed } = await startSealedTurn()

    const result = await session.reply("binv_sealed", "All done — auth module refactored.")

    expect(result.ok).toBe(true)
    expect(calls.complete).toHaveLength(0)
    expect(calls.completeSealed).toHaveLength(1)
    const sealed = calls.completeSealed[0]!
    expect(sealed.callbackToken).toBe("cbtok")
    const reply = sealed.body.reply as SealedReplyBody
    expect(await openSealed(reply)).toBe("All done — auth module refactored.")
    // The seal is bound to the fresh message id in the root stream's AAD.
    expect(new TextDecoder().decode(base64ToBytes(reply.envelope.aad))).toBe(
      `${ROOT_STREAM}|${reply.messageId}|${BOT_SENDER}`
    )
  })

  test("sendInterim encrypts + uploads THREA_ATTACH files and seals the refs into the payload", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sealed-interim-attach-"))
    tempDirs.push(dir)
    const filePath = join(dir, "report.html")
    const plaintext = new TextEncoder().encode("<h1>secret report</h1>")
    writeFileSync(filePath, plaintext)
    const { session, calls, uploads, openSealedPayload } = await startSealedTurn()

    const result = await session.sendInterim("binv_sealed", `Progress so far.\nTHREA_ATTACH: ${filePath}`)

    expect(result.ok).toBe(true)
    expect([...calls.sendMessage, ...calls.invocationMessages]).toHaveLength(0)
    expect(calls.sealedMessages).toHaveLength(1)
    // The upload was ciphertext-only, flagged e2e, under the placeholder name.
    expect(uploads).toHaveLength(1)
    expect(uploads[0]!.e2e).toBe("true")
    expect(uploads[0]!.filename).toBe("encrypted")
    expect(Array.from(uploads[0]!.bytes)).not.toEqual(Array.from(plaintext))
    // The wire body binds the row; the sealed payload carries the ref that opens it.
    const wire = calls.sealedMessages[0]!.body as SealedReplyBody & { attachmentIds?: string[] }
    expect(wire.attachmentIds).toEqual(["att_up_1"])
    const payload = await openSealedPayload(calls.sealedMessages[0]!.body)
    expect(payload.contentMarkdown).toBe("Progress so far.")
    expect(payload.contentMarkdown).not.toContain("THREA_ATTACH")
    expect(payload.attachmentRefs).toHaveLength(1)
    const ref = payload.attachmentRefs[0]!
    expect(ref).toMatchObject({ attachmentId: "att_up_1", filename: "report.html", mimeType: "text/html" })
    const decrypted = await decryptAttachmentBytes({ ciphertext: uploads[0]!.bytes, key: ref.key, iv: ref.iv })
    expect(new TextDecoder().decode(decrypted)).toBe("<h1>secret report</h1>")
  })

  test("a missing THREA_ATTACH file surfaces as a sealed failure note, never plaintext", async () => {
    const { session, calls, uploads, openSealedPayload } = await startSealedTurn()

    const result = await session.sendInterim("binv_sealed", "Progress.\nTHREA_ATTACH: ./does-not-exist.txt")

    expect(result.ok).toBe(true)
    expect(uploads).toHaveLength(0)
    const payload = await openSealedPayload(calls.sealedMessages[0]!.body)
    expect(payload.contentMarkdown).toContain("Progress.")
    expect(payload.contentMarkdown).toContain("Attachment upload failed:")
    expect(payload.attachmentRefs).toEqual([])
    const wire = calls.sealedMessages[0]!.body as SealedReplyBody & { attachmentIds?: string[] }
    expect(wire.attachmentIds).toBeUndefined()
  })

  test("postToStream routes through the sealed wire while a sealed turn runs in that stream", async () => {
    const { session, calls, openSealed } = await startSealedTurn()

    await session.postToStream(ROOT_STREAM, { content: "**Claude Code wants to run `Bash`**" })

    expect([...calls.sendMessage, ...calls.invocationMessages]).toHaveLength(0)
    expect(calls.sealedMessages).toHaveLength(1)
    expect(await openSealed(calls.sealedMessages[0]!.body)).toBe("**Claude Code wants to run `Bash`**")
  })

  test("the idle-timeout close seals its note instead of posting plaintext", async () => {
    const { session, calls, openSealed } = await startSealedTurn()

    await fireIdleTimeout(session, "binv_sealed")

    expect(calls.complete).toHaveLength(0)
    expect(calls.completeSealed).toHaveLength(1)
    const body = calls.completeSealed[0]!.body
    expect(await openSealed(body.reply as SealedReplyBody)).toContain("This Threa request closed without a reply.")
  })
})

describe("sealed concurrent posts", () => {
  test("keeps a failed post's sealed body while a concurrent later post runs", async () => {
    const { session, control, sealedMessageAttempts, openSealed } = await startSealedTurn()
    const firstOnWire = gate()
    const releaseFirst = gate()
    let attempts = 0
    control.onSealedMessage = async () => {
      attempts += 1
      if (attempts !== 1) return
      firstOnWire.open()
      await releaseFirst.promise
    }
    control.failNextSealedMessage = 1

    const first = session.sendInterim("binv_sealed", "first")
    await firstOnWire.promise
    const later = session.sendInterim("binv_sealed", "second")
    releaseFirst.open()
    const [failed, sent] = await Promise.all([first, later])
    const retried = await session.sendInterim("binv_sealed", "first")

    expect(failed).toMatchObject({ ok: false, retryable: true })
    expect(sent.ok).toBe(true)
    expect(retried.ok).toBe(true)
    expect(sealedMessageAttempts.map((body) => body.messageId)).toEqual([
      sealedMessageAttempts[0]!.messageId,
      sealedMessageAttempts[1]!.messageId,
      sealedMessageAttempts[0]!.messageId,
    ])
    expect(sealedMessageAttempts[1]!.messageId).not.toBe(sealedMessageAttempts[0]!.messageId)
    expect(await Promise.all(sealedMessageAttempts.map(openSealed))).toEqual(["first", "second", "first"])
  })
})

describe("sealed late delivery after completion", () => {
  test("a late send seals and posts a follow-up the owner key opens, with the request still closed", async () => {
    const { session, calls, openSealed } = await startSealedTurn()
    await session.reply("binv_sealed", "All done.")

    const late = await session.sendInterim("binv_sealed", "One more thought, sealed.")

    expect(late.ok).toBe(true)
    expect([...calls.sendMessage, ...calls.invocationMessages]).toHaveLength(0)
    expect(calls.sealedMessages).toHaveLength(1)
    expect(calls.sealedMessages[0]!.callbackToken).toBe("cbtok")
    expect(await openSealed(calls.sealedMessages[0]!.body)).toBe("One more thought, sealed.")
    expect(calls.completeSealed).toHaveLength(1)
  })

  test("a failed late post retries with the SAME sealed body, message id, and upload", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sealed-late-retry-"))
    tempDirs.push(dir)
    const filePath = join(dir, "log.txt")
    writeFileSync(filePath, "retry me")
    const { session, calls, uploads, control } = await startSealedTurn()
    await session.reply("binv_sealed", "All done.")
    const text = `Late note.\nTHREA_ATTACH: ${filePath}`

    control.failNextSealedMessage = 1
    const first = await session.sendInterim("binv_sealed", text)
    const retry = await session.sendInterim("binv_sealed", text)

    expect(first).toMatchObject({ ok: false, retryable: true })
    expect(retry.ok).toBe(true)
    expect(uploads).toHaveLength(1)
    expect(calls.sealedMessages).toHaveLength(1)
    const wire = calls.sealedMessages[0]!.body as SealedReplyBody & { attachmentIds?: string[] }
    expect(wire.attachmentIds).toEqual(["att_up_1"])
  })
})

describe("harness-created E2E scratchpad (two-phase create)", () => {
  function makeE2eCreateSession(opts: {
    e2eEnabledOnCreate: boolean
    provisionFailures?: number
    keyScope?: E2eKeyScope
  }) {
    const dir = mkdtempSync(join(tmpdir(), "sealed-create-"))
    tempDirs.push(dir)
    const calls = {
      createBodies: [] as Array<Record<string, unknown>>,
      provisioned: [] as Array<{ streamId: string; body: { keyGeneration: number; wraps: unknown[] } }>,
      ownerKeyFetches: 0,
      presence: [] as Array<Record<string, unknown>>,
      timeline: [] as Array<{ advertised: string[] } | { provisioned: string[] }>,
    }
    let remainingFailures = opts.provisionFailures ?? 0
    const client = {
      createSession: async (body: Record<string, unknown>) => {
        calls.createBodies.push(body)
        return {
          linkId: "link_1",
          rootStreamId: ROOT_STREAM,
          activeStreamId: ROOT_STREAM,
          runtimeSessionId: "rts-test",
          streamUrlPath: `/w/ws_1/s/${ROOT_STREAM}`,
          e2eEnabled: opts.e2eEnabledOnCreate,
        }
      },
      getOwnerE2eKey: async () => {
        calls.ownerKeyFetches++
        return { keyId: "uik_owner", publicKey: OWNER_PUBLIC_KEY_B64 }
      },
      provisionStreamKeyWraps: async (streamId: string, body: { keyGeneration: number; wraps: unknown[] }) => {
        if (remainingFailures > 0) {
          remainingFailures--
          throw new Error("transient")
        }
        calls.provisioned.push({ streamId, body })
        calls.timeline.push({
          provisioned: (body.wraps as Array<{ recipientKeyId: string }>).map((wrap) => wrap.recipientKeyId),
        })
      },
      claim: async () => null,
    }
    const transport = {
      connect: async () => {},
      disconnect: () => {},
      socketConnected: false,
      updatePresence: async (body: Record<string, unknown>) => {
        calls.presence.push(body)
        calls.timeline.push({
          advertised: ((body.e2eKeys ?? []) as Array<{ keyId: string }>).map((key) => key.keyId),
        })
      },
      recordSteps: async () => true,
      recordSealedSteps: async () => true,
    }
    const session = new RemoteSession({
      config: { ...makeConfig(dir), e2e: true, ...(opts.keyScope ? { keyScope: opts.keyScope } : {}) },
      client: client as unknown as ThreaClient,
      delegate: { deliverTurn: async () => {} },
      runtime: RUNTIME,
      transport: transport as unknown as BotRuntimeTransport,
    })
    return { session, calls }
  }

  let OWNER_PUBLIC_KEY_B64 = ""
  async function ownerKeyPair() {
    const pair = await ownerSuite.kem.generateKeyPair()
    OWNER_PUBLIC_KEY_B64 = bytesToBase64(new Uint8Array(await ownerSuite.kem.serializePublicKey(pair.publicKey)))
    return pair
  }

  test("creates with the owner key and provisions owner+BIK wraps the owner can open", async () => {
    const owner = await ownerKeyPair()
    const { session, calls } = makeE2eCreateSession({ e2eEnabledOnCreate: true })

    await (session as any).ensureLink()

    expect(calls.createBodies[0]?.e2e).toEqual({ ownerKeyId: "uik_owner" })
    expect(calls.provisioned).toHaveLength(1)
    const { streamId, body } = calls.provisioned[0]!
    expect({ streamId, keyGeneration: body.keyGeneration }).toEqual({ streamId: ROOT_STREAM, keyGeneration: 0 })
    const wraps = body.wraps as Array<{
      recipientKind: string
      recipientKeyId: string
      wrapEnc: string
      wrapCt: string
    }>
    expect(wraps.map((w) => w.recipientKind).sort()).toEqual(["bot", "user"])
    // The owner's private key opens the user-slot wrap — the ceremony is real.
    const ownerWrap = wraps.find((w) => w.recipientKind === "user")!
    const opened = await ownerSuite.open(
      { recipientKey: owner.privateKey, enc: base64ToBytes(ownerWrap.wrapEnc) },
      base64ToBytes(ownerWrap.wrapCt),
      buildWrapAad({ streamId: ROOT_STREAM, keyGeneration: 0, recipientKeyId: "uik_owner" })
    )
    expect(new Uint8Array(opened)).toHaveLength(32)
  })

  test("retries a transiently-failing provisioning with the SAME wraps", async () => {
    await ownerKeyPair()
    const { session, calls } = makeE2eCreateSession({ e2eEnabledOnCreate: true, provisionFailures: 2 })

    await (session as any).ensureLink()

    expect(calls.provisioned).toHaveLength(1)
  })

  test("should advertise the stream's bot key before provisioning the wraps addressed to it", async () => {
    await ownerKeyPair()
    const { session, calls } = makeE2eCreateSession({ e2eEnabledOnCreate: true, keyScope: "stream" })

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await (session as any).ensureLink()

    const provisionAt = calls.timeline.findIndex((entry) => "provisioned" in entry)
    const botKeyId = (
      calls.provisioned[0]!.body.wraps as Array<{ recipientKind: string; recipientKeyId: string }>
    ).find((wrap) => wrap.recipientKind === "bot")!.recipientKeyId
    const advertisedFirst = calls.timeline
      .slice(0, provisionAt)
      .flatMap((entry) => ("advertised" in entry ? entry.advertised : []))
    expect(advertisedFirst).toContain(botKeyId)
  })
})
