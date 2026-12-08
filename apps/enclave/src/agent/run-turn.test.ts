import { describe, expect, it } from "vitest"
import { createWebSearchEngines } from "@threahq/agent-runtime/runtime"
import {
  ATTACHMENT_AAD,
  ATTACHMENT_KEY_GENERATION,
  buildMessageAad,
  buildSummaryAad,
  buildWrapAad,
  bytesToBase64,
  generateStreamKey,
  openMessageAsString,
  parseSealedPayload,
  sealMessage,
  serializeSealedPayload,
  utf8Encode,
  wrapStreamKey,
  type AttachmentRef,
} from "@threahq/crypto"
import type {
  EnclaveMidTurnMessage,
  SealedReply,
  SealedStep,
  SealedStepStart,
  EnclaveSealedSubstep,
  EnclaveSessionAssignment,
} from "@threahq/types"
import { createEnclaveKeyPair, type EnclaveKeyPair } from "../keystore"
import type { RawChatFn, RawChatRequest, RawChatResult } from "../llm"
import { InvokeError, runEnclaveTurn } from "./run-turn"

const STREAM_ID = "stream_journal"
const GEN = 0

/** Collects the replies and sealed trace steps/substeps the loop streams back. */
function collector(): {
  onMessage: (r: SealedReply) => Promise<void>
  onStepStarted: (s: SealedStepStart) => Promise<void>
  onStep: (s: SealedStep) => Promise<void>
  onSubstep: (s: EnclaveSealedSubstep) => Promise<void>
  sent: SealedReply[]
  started: SealedStepStart[]
  steps: SealedStep[]
  substeps: EnclaveSealedSubstep[]
} {
  const sent: SealedReply[] = []
  const started: SealedStepStart[] = []
  const steps: SealedStep[] = []
  const substeps: EnclaveSealedSubstep[] = []
  return {
    sent,
    started,
    steps,
    substeps,
    onMessage: async (r) => void sent.push(r),
    onStepStarted: async (s) => void started.push(s),
    onStep: async (s) => void steps.push(s),
    onSubstep: async (s) => void substeps.push(s),
  }
}

async function wrapSskToEnclave(keyPair: EnclaveKeyPair, ssk: Uint8Array, keyGeneration = GEN) {
  const wrap = await wrapStreamKey({
    key: ssk,
    recipientPublicKey: keyPair.publicKey,
    aad: buildWrapAad({ streamId: STREAM_ID, keyGeneration, recipientKeyId: keyPair.keyId }),
  })
  return { keyGeneration, wrapEnc: bytesToBase64(wrap.enc), wrapCt: bytesToBase64(wrap.ct) }
}

async function sealUnder(ssk: Uint8Array, text: string, messageId: string, senderId: string, keyGeneration = GEN) {
  const sealed = await sealMessage({
    key: ssk,
    keyGeneration,
    payload: text,
    aad: buildMessageAad({ streamId: STREAM_ID, messageId, senderId }),
  })
  return { ciphertext: bytesToBase64(sealed.ciphertext), envelope: sealed.envelope }
}

/** Seal a prior rolling summary under the real summary slot (`buildSummaryAad`), as the enclave does. */
async function sealSummaryUnder(ssk: Uint8Array, text: string, keyGeneration = GEN) {
  const sealed = await sealMessage({
    key: ssk,
    keyGeneration,
    payload: text,
    aad: buildSummaryAad({ streamId: STREAM_ID, keyGeneration }),
  })
  return { ciphertext: bytesToBase64(sealed.ciphertext), envelope: sealed.envelope }
}

/** Returns queued responses in order (falling back to the last), recording what it saw. */
function stubChat(responses: RawChatResult | RawChatResult[]): { fn: RawChatFn; seen: RawChatRequest[] } {
  const queue = Array.isArray(responses) ? [...responses] : [responses]
  const seen: RawChatRequest[] = []
  const fn: RawChatFn = async (req) => {
    seen.push(req)
    return queue.length > 1 ? queue.shift()! : queue[0]!
  }
  return { fn, seen }
}

function textReply(text: string): RawChatResult {
  return {
    message: { content: text },
    model: "stub/model",
    usage: { prompt_tokens: 11, completion_tokens: 7, cost: 0.002 },
  }
}

function sendMessageReply(...contents: string[]): RawChatResult {
  return {
    message: {
      content: null,
      tool_calls: contents.map((content, i) => ({
        id: `call_${i}`,
        type: "function" as const,
        function: { name: "send_message", arguments: JSON.stringify({ content }) },
      })),
    },
    model: "stub/model",
    usage: { prompt_tokens: 11, completion_tokens: 7 },
  }
}

function toolCallReply(name: string, args: Record<string, unknown>): RawChatResult {
  return {
    message: {
      content: null,
      tool_calls: [{ id: "call_tool", type: "function" as const, function: { name, arguments: JSON.stringify(args) } }],
    },
    model: "stub/model",
    usage: { prompt_tokens: 5, completion_tokens: 3 },
  }
}

function baseRequest(over: Partial<EnclaveSessionAssignment>): EnclaveSessionAssignment {
  return {
    sessionId: "session_test",
    callbackToken: "cbtok_test",
    workspaceId: "ws_test",
    streamId: STREAM_ID,
    wraps: [],
    history: [],
    prompt: { ciphertext: "", envelope: { v: 2, keyGeneration: GEN, iv: "", aad: "" } },
    system: "You are Ariadne.",
    model: "anthropic/claude-sonnet-4.6",
    reply: { keyGeneration: GEN, senderId: "persona_ariadne" },
    ...over,
  }
}

/**
 * The system prompt as the model receives it. The stable half now rides content
 * parts so it can carry a cache breakpoint, and the per-turn half follows as a
 * second system message — so reconstruct across every leading system message
 * rather than reading `messages[0].content` as a string.
 */
function systemText(req: { messages: { role: string; content: unknown }[] } | undefined): string {
  const out: string[] = []
  for (const m of req?.messages ?? []) {
    if (m.role !== "system") break
    out.push(
      typeof m.content === "string"
        ? m.content
        : ((m.content as { type: string; text?: string }[] | null) ?? [])
            .map((part) => (part.type === "text" ? (part.text ?? "") : ""))
            .join("")
    )
  }
  return out.join("\n\n")
}

/** Messages after the leading system block(s). */
function nonSystemMessages(req: { messages: { role: string }[] } | undefined) {
  return (req?.messages ?? []).filter((m) => m.role !== "system")
}

describe("runEnclaveTurn", () => {
  it("opens the forwarded turn and seals a reply the owner's SSK can recover", async () => {
    const keyPair = await createEnclaveKeyPair()
    const ssk = generateStreamKey()
    const wrap = await wrapSskToEnclave(keyPair, ssk)
    const prompt = await sealUnder(ssk, "What's the capital of France?", "msg_user", "usr_owner")
    const chat = stubChat(textReply("Paris."))
    const { onMessage, onStepStarted, onStep, onSubstep, sent, steps } = collector()

    const result = await runEnclaveTurn(
      { keyPair, rawChat: chat.fn, onMessage, onStepStarted, onStep, onSubstep },
      baseRequest({ wraps: [wrap], prompt })
    )

    // The model saw the system prompt then the decrypted user turn — never ciphertext —
    // and was offered the send_message tool. The shipped prompt leads; the
    // wired tools' prose (read_url + general_research here) is appended in-enclave.
    expect(chat.seen[0]?.messages[0]?.role).toBe("system")
    expect(systemText(chat.seen[0])).toMatch(/^You are Ariadne\./)
    expect(systemText(chat.seen[0])).toContain("## Reading URLs")
    expect(nonSystemMessages(chat.seen[0])).toEqual([{ role: "user", content: "What's the capital of France?" }])
    expect(chat.seen[0]?.tools?.some((t) => t.function.name === "send_message")).toBe(true)

    // Exactly one reply, streamed via onMessage, sealed under the same SSK and
    // bound to the id the enclave minted (also returned in messageIds).
    expect(sent).toHaveLength(1)
    const reply = sent[0]!
    expect(reply.messageId).toMatch(/^msg_/)
    expect(result.messageIds).toEqual([reply.messageId])
    const replyText = await openMessageAsString({
      key: ssk,
      envelope: reply.envelope,
      ciphertext: Buffer.from(reply.ciphertext, "base64"),
    })
    expect(replyText).toBe("Paris.")
    expect(reply.envelope.keyGeneration).toBe(GEN)
    expect(result.model).toBe("anthropic/claude-sonnet-4.6")
    // Token counts and OpenRouter's billed cost are summed across the turn and
    // returned for the backend to record (#9).
    expect(result.usage).toEqual({ promptTokens: 11, completionTokens: 7, cost: 0.002 })

    // The reply is also traced as a sealed message_sent step the same SSK opens,
    // linked to the reply id (its content is ciphertext on the wire).
    const messageStep = steps.find((s) => s.stepType === "message_sent")
    expect(messageStep).toBeDefined()
    expect(messageStep!.stepId).toMatch(/^step_/)
    expect(messageStep!.messageId).toBe(reply.messageId)
    const stepText = await openMessageAsString({
      key: ssk,
      envelope: messageStep!.envelope,
      ciphertext: Buffer.from(messageStep!.ciphertext, "base64"),
    })
    expect(stepText).toBe("Paris.")
  })

  it("pulls a mid-turn message, reconsiders the draft, and reports the advanced boundary (UX-12)", async () => {
    const keyPair = await createEnclaveKeyPair()
    const ssk = generateStreamKey()
    const wrap = await wrapSskToEnclave(keyPair, ssk)
    const prompt = await sealUnder(ssk, "Plan a weekend in France.", "msg_user", "usr_owner")

    // A follow-up the owner sends mid-turn, sealed under the same SSK — the
    // enclave opens it with the wrap it already holds, no new key machinery.
    const followUp = await sealUnder(ssk, "Actually, also cover Lyon.", "msg_followup", "usr_owner")
    const midTurn: EnclaveMidTurnMessage = {
      messageId: "msg_followup",
      sequence: "42",
      authorId: "usr_owner",
      authorType: "user",
      authorName: "Owner",
      createdAt: "2026-06-13T10:00:00.000Z",
      ciphertext: followUp.ciphertext,
      envelope: followUp.envelope,
    }

    // First poll hands back the follow-up; subsequent polls are empty. Record the
    // `after` cursor so we can prove it advances past the injected sequence.
    const pollAfter: bigint[] = []
    let polls = 0
    const pollNewMessages = async (afterSequence: bigint): Promise<EnclaveMidTurnMessage[]> => {
      pollAfter.push(afterSequence)
      return polls++ === 0 ? [midTurn] : []
    }

    // Draft, then revise after the interjection lands.
    const chat = stubChat([sendMessageReply("A two-day Paris plan."), sendMessageReply("A Paris + Lyon plan.")])
    const { onMessage, onStepStarted, onStep, onSubstep, sent } = collector()

    const result = await runEnclaveTurn(
      { keyPair, rawChat: chat.fn, onMessage, onStepStarted, onStep, onSubstep, pollNewMessages },
      baseRequest({ wraps: [wrap], prompt })
    )

    // The loop saw the decrypted follow-up injected as user context before it
    // committed — never ciphertext — so the revised reply is what ships.
    const reconsiderTurn = chat.seen.at(-1)
    const injected = reconsiderTurn?.messages.some(
      (m) => m.role === "user" && String(m.content).includes("Actually, also cover Lyon.")
    )
    expect(injected).toBe(true)

    expect(sent).toHaveLength(1)
    const replyText = await openMessageAsString({
      key: ssk,
      envelope: sent[0]!.envelope,
      ciphertext: Buffer.from(sent[0]!.ciphertext, "base64"),
    })
    expect(replyText).toBe("A Paris + Lyon plan.")

    // The boundary seeds at 0 (the backend clamps the floor to the trigger), then
    // advances past the injected message so the second poll asks for newer rows.
    expect(pollAfter[0]).toBe(0n)
    expect(pollAfter.at(-1)).toBe(42n)
    // The advanced boundary is reported so the backend's catch-up skips the
    // follow-up the reply already addressed.
    expect(result.lastProcessedSequence).toBe("42")
  })

  it("folds the overflow under the char budget and POSTs a sealed summary with the advanced cursor (C-2)", async () => {
    const keyPair = await createEnclaveKeyPair()
    const ssk = generateStreamKey()
    const wrap = await wrapSskToEnclave(keyPair, ssk)
    const h1 = await sealUnder(ssk, "Old message one, plenty of content.", "msg_1", "usr_owner")
    const h2 = await sealUnder(ssk, "Old message two, also content.", "msg_2", "usr_owner")
    const h3 = await sealUnder(ssk, "Newest history kept verbatim.", "msg_3", "usr_owner")
    const prompt = await sealUnder(ssk, "Now answer.", "msg_user", "usr_owner")
    // First chat = the turn's reply; second = the rolling-summary fold call.
    const chat = stubChat([textReply("Answered."), textReply("Rolling memory of the older turns.")])
    const { onMessage, onStepStarted, onStep, onSubstep } = collector()

    let sealedSummary: {
      ciphertext: string
      envelope: { keyGeneration: number }
      lastSummarizedSequence: string
    } | null = null
    await runEnclaveTurn(
      {
        keyPair,
        rawChat: chat.fn,
        onMessage,
        onStepStarted,
        onStep,
        onSubstep,
        onSealedSummary: async (s) => void (sealedSummary = s),
      },
      baseRequest({
        wraps: [wrap],
        prompt,
        // Tiny budget: only the trigger + newest history stay verbatim; the two
        // older messages overflow and fold into the summary.
        maxChars: 1,
        history: [
          { ...h1, role: "user", sequence: "1" },
          { ...h2, role: "user", sequence: "2" },
          { ...h3, role: "user", sequence: "3" },
        ],
      })
    )

    expect(sealedSummary).not.toBeNull()
    // The cursor advances to the highest folded sequence; the newest (msg_3) was
    // kept verbatim, so the overflow folded is msg_1 and msg_2.
    expect(sealedSummary!.lastSummarizedSequence).toBe("2")
    expect(sealedSummary!.envelope.keyGeneration).toBe(GEN)
    const opened = await openMessageAsString({
      key: ssk,
      envelope: sealedSummary!.envelope as never,
      ciphertext: Buffer.from(sealedSummary!.ciphertext, "base64"),
    })
    expect(opened).toBe("Rolling memory of the older turns.")
  })

  it("skips the fold when a prior summary was shipped but its generation can't be opened (no data loss on key roll)", async () => {
    const keyPair = await createEnclaveKeyPair()
    const ssk = generateStreamKey()
    const wrap = await wrapSskToEnclave(keyPair, ssk)
    // A prior summary sealed under a generation this enclave holds NO wrap for
    // (the key rolled and the wrap hasn't been revived yet): it ships, but the
    // enclave can't open it. Folding a replacement would advance the cursor past
    // the already-summarized messages 1..K and erase them, so the fold must skip.
    const priorSummary = await sealSummaryUnder(generateStreamKey(), "Earlier memory the enclave can't open.", 99)
    const h1 = await sealUnder(ssk, "Old one, plenty of content.", "msg_1", "usr_owner")
    const h2 = await sealUnder(ssk, "Old two, also content.", "msg_2", "usr_owner")
    const prompt = await sealUnder(ssk, "Continue.", "msg_user", "usr_owner")
    const chat = stubChat(textReply("Okay."))
    const { onMessage, onStepStarted, onStep, onSubstep } = collector()

    let summarized = false
    await runEnclaveTurn(
      {
        keyPair,
        rawChat: chat.fn,
        onMessage,
        onStepStarted,
        onStep,
        onSubstep,
        onSealedSummary: async () => void (summarized = true),
      },
      baseRequest({
        wraps: [wrap],
        prompt,
        priorSummary,
        summaryCursor: "1",
        maxChars: 1, // forces overflow that would otherwise fold
        history: [
          { ...h1, role: "user", sequence: "2" },
          { ...h2, role: "user", sequence: "3" },
        ],
      })
    )

    // The unreadable prior summary is preserved by NOT writing a replacement.
    expect(summarized).toBe(false)
  })

  it("runs a tool call and seals its trace step under the SSK", async () => {
    const keyPair = await createEnclaveKeyPair()
    const ssk = generateStreamKey()
    const wrap = await wrapSskToEnclave(keyPair, ssk)
    const prompt = await sealUnder(ssk, "Read that page for me.", "msg_user", "usr_owner")
    // Turn 1: the model calls read_url (SSRF guard blocks localhost before any
    // real network egress — keeps the test hermetic). Turn 2: it answers.
    const chat = stubChat([
      toolCallReply("read_url", { url: "http://localhost/secret" }),
      textReply("Couldn't read it."),
    ])
    const { onMessage, onStepStarted, onStep, onSubstep, sent, steps } = collector()

    const result = await runEnclaveTurn(
      {
        keyPair,
        rawChat: chat.fn,
        onMessage,
        onStepStarted,
        onStep,
        onSubstep,
        tools: { webSearchEngines: createWebSearchEngines({ exa: "exa-test" }) },
      },
      baseRequest({ wraps: [wrap], prompt })
    )

    // The model was offered the enclave web tools alongside send_message.
    const offered = chat.seen[0]?.tools?.map((t) => t.function.name) ?? []
    expect(offered).toEqual(expect.arrayContaining(["web_search", "read_url", "general_research", "send_message"]))

    // The completed tool call was sealed as a trace step the owner's SSK opens.
    const toolStep = steps.find((s) => s.stepType === "visit_page")
    expect(toolStep).toBeDefined()
    expect(toolStep!.stepId).toMatch(/^step_/)
    const opened = await openMessageAsString({
      key: ssk,
      envelope: toolStep!.envelope,
      ciphertext: Buffer.from(toolStep!.ciphertext, "base64"),
    })
    // read_url's trace content is a JSON blob carrying the requested url.
    expect(opened).toContain("localhost")

    // The turn still produced its reply, streamed and reported under the same id.
    expect(result.messageIds[0]).toMatch(/^msg_/)
    expect(sent.find((m) => m.messageId === result.messageIds[0])).toBeDefined()
  })

  it("seals the turn's citation sources inside the reply payload (E2EE-9)", async () => {
    const keyPair = await createEnclaveKeyPair()
    const ssk = generateStreamKey()
    const wrap = await wrapSskToEnclave(keyPair, ssk)
    const prompt = await sealUnder(ssk, "What causes the tides?", "msg_user", "usr_owner")

    // Hermetic Exa: web_search's fetch returns one titled result, so the
    // tool reports a SourceItem the loop accumulates into the commit payload.
    const originalFetch = globalThis.fetch
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          results: [{ title: "Tide Atlas", url: "https://tides.example/atlas", text: "the moon" }],
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      )) as unknown as typeof fetch

    try {
      const chat = stubChat([toolCallReply("web_search", { query: "tides" }), textReply("Tides come from the moon.")])
      const { onMessage, onStepStarted, onStep, onSubstep, sent } = collector()

      await runEnclaveTurn(
        {
          keyPair,
          rawChat: chat.fn,
          onMessage,
          onStepStarted,
          onStep,
          onSubstep,
          tools: { webSearchEngines: createWebSearchEngines({ exa: "exa-test" }) },
        },
        baseRequest({ wraps: [wrap], prompt })
      )

      // The reply's sealed payload carries the sources INSIDE the ciphertext —
      // the wire (`SealedReply`) stays ciphertext + envelope only, so the
      // backend never learns what was researched.
      expect(sent).toHaveLength(1)
      const raw = await openMessageAsString({
        key: ssk,
        envelope: sent[0]!.envelope,
        ciphertext: Buffer.from(sent[0]!.ciphertext, "base64"),
      })
      const payload = parseSealedPayload(raw)
      expect(payload.contentMarkdown).toBe("Tides come from the moon.")
      expect(payload.sources).toEqual([{ title: "Tide Atlas", url: "https://tides.example/atlas" }])
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  it("decrypts the trigger's attachments and feeds them as multimodal content", async () => {
    const keyPair = await createEnclaveKeyPair()
    const ssk = generateStreamKey()
    const wrap = await wrapSskToEnclave(keyPair, ssk)

    // Encrypt two files exactly as the browser does: a fresh per-file key, the
    // single-key attachment envelope (gen 0, the domain-separation AAD).
    const encryptFile = async (bytes: Uint8Array, mimeType: string, filename: string, attachmentId: string) => {
      const fileKey = generateStreamKey()
      const sealed = await sealMessage({
        key: fileKey,
        keyGeneration: ATTACHMENT_KEY_GENERATION,
        payload: bytes,
        aad: ATTACHMENT_AAD,
      })
      const ref: AttachmentRef = {
        attachmentId,
        key: bytesToBase64(fileKey),
        iv: sealed.envelope.iv,
        filename,
        mimeType,
        sizeBytes: bytes.length,
      }
      return { ref, ciphertext: bytesToBase64(sealed.ciphertext) }
    }

    const img = await encryptFile(utf8Encode("fake-png-bytes"), "image/png", "shot.png", "attach_img")
    const pdf = await encryptFile(utf8Encode("fake-pdf-bytes"), "application/pdf", "contract.pdf", "attach_pdf")

    // The prompt seals the versioned wrapper carrying both refs (the per-file keys
    // ride here, inside the SSK ciphertext — never on the wire).
    const prompt = await sealUnder(
      ssk,
      serializeSealedPayload("review these", { attachmentRefs: [img.ref, pdf.ref] }),
      "msg_user",
      "usr_owner"
    )
    const chat = stubChat(textReply("On it."))
    const { onMessage, onStepStarted, onStep, onSubstep } = collector()

    await runEnclaveTurn(
      { keyPair, rawChat: chat.fn, onMessage, onStepStarted, onStep, onSubstep },
      baseRequest({
        wraps: [wrap],
        prompt,
        // The backend shipped the opaque ciphertext inline (the enclave can't reach S3).
        attachmentCiphertexts: [
          { attachmentId: "attach_img", ciphertext: img.ciphertext },
          { attachmentId: "attach_pdf", ciphertext: pdf.ciphertext },
        ],
      })
    )

    // The model received the clean markdown (not the JSON wrapper) plus the
    // decrypted image as an image_url data URL and the PDF as a file part —
    // exactly what OpenRouter forwards to a vision/PDF-capable model.
    const userMsg = chat.seen[0]?.messages.find((m) => m.role === "user")
    expect(userMsg?.content).toEqual([
      { type: "text", text: "review these" },
      { type: "image_url", image_url: { url: `data:image/png;base64,${bytesToBase64(utf8Encode("fake-png-bytes"))}` } },
      {
        type: "file",
        file: {
          filename: "contract.pdf",
          file_data: `data:application/pdf;base64,${bytesToBase64(utf8Encode("fake-pdf-bytes"))}`,
        },
      },
    ])
  })

  it("rejects when the prompt's generation has no wrap (can't read the trigger)", async () => {
    const keyPair = await createEnclaveKeyPair()
    const promptSsk = generateStreamKey()
    const otherSsk = generateStreamKey()
    const wrap = await wrapSskToEnclave(keyPair, otherSsk, 7)
    const prompt = await sealUnder(promptSsk, "hi", "msg_user", "usr_owner", GEN)

    const collected = collector()
    await expect(
      runEnclaveTurn(
        {
          keyPair,
          rawChat: stubChat(textReply("x")).fn,
          onMessage: collected.onMessage,
          onStepStarted: collected.onStepStarted,
          onStep: collected.onStep,
          onSubstep: collected.onSubstep,
        },
        baseRequest({ wraps: [wrap], prompt, reply: { keyGeneration: 7, senderId: "persona_ariadne" } })
      )
    ).rejects.toBeInstanceOf(InvokeError)
  })
})
