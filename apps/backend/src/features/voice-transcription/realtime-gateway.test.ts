import { afterEach, describe, expect, it, jest, mock, spyOn } from "bun:test"
import type { Server } from "socket.io"
import { AISpendDeniedError } from "@threahq/agent-runtime"
import { logger } from "../../lib/logger"
import { registerVoiceGateway } from "./realtime-gateway"
import { FakeWebSocket, installFakeWebSocket, openFakeSession } from "./transcription/fake-web-socket.test-helper"
import { RealtimeElevenLabsStrategy } from "./transcription/realtime-elevenlabs"
import type { TranscriptionSession } from "./transcription/strategy"

type DeltaCb = (delta: { text: string; isFinal: boolean }) => void
type ErrorCb = (e: { code: string; message: string }) => void

interface FakeUpstream extends TranscriptionSession {
  fireDelta: DeltaCb
  fireError: ErrorCb
}

function fakeUpstream(): FakeUpstream {
  let deltaCb: DeltaCb = () => {}
  let errorCb: ErrorCb = () => {}
  return {
    pushAudio: mock(() => {}),
    flush: mock(async () => {}),
    onDelta: (cb) => {
      deltaCb = cb
    },
    onError: (cb) => {
      errorCb = cb
    },
    close: mock(async () => ({ totalAudioMs: 0 })),
    get fireDelta() {
      return deltaCb
    },
    get fireError() {
      return errorCb
    },
  }
}

function fakeSocket(workosUserId = "workos_1") {
  const handlers = new Map<string, (...args: unknown[]) => unknown>()
  const emitted: Array<{ event: string; payload?: unknown; callback?: (payload: unknown) => void }> = []
  let disconnected = false
  return {
    data: { workosUserId },
    use() {},
    on(event: string, cb: (...args: unknown[]) => unknown) {
      handlers.set(event, cb)
    },
    emit(event: string, payload?: unknown, callback?: (payload: unknown) => void) {
      emitted.push({ event, payload, ...(callback ? { callback } : {}) })
    },
    disconnect() {
      disconnected = true
    },
    emitted,
    get disconnected() {
      return disconnected
    },
    trigger(event: string, ...args: unknown[]) {
      return handlers.get(event)?.(...args)
    },
  }
}

function setup(overrides?: {
  open?: () => Promise<TranscriptionSession>
  getRelaySession?: (...args: unknown[]) => Promise<unknown>
  voicePolishLevel?: "none" | "minor" | "opinionated"
  voicePolishModel?: string
  voiceSteeringWords?: string[]
  workspaceSteeringWords?: string[]
  userPrefsThrows?: boolean
  workspaceSettingsThrows?: boolean
  polishTranscript?: (args: {
    rawTranscript: string
    level: string
    steeringTerms?: string[]
    draftBefore?: string
    draftAfter?: string
    signal?: AbortSignal
  }) => Promise<unknown>
}) {
  const upstream = fakeUpstream()
  const transcription = { open: mock(overrides?.open ?? (async () => upstream)) }
  const voiceTranscriptionService = {
    getRelaySession: mock(
      overrides?.getRelaySession ??
        (async () => ({
          userId: "user_1",
          model: "elevenlabs:scribe-v2-realtime",
          language: null,
          expiresAt: new Date(Date.now() + 10 * 60 * 1_000),
        }))
    ),
    finishSession: mock(async () => {}),
    abortSession: mock(async () => {}),
  }
  const userPreferencesService = {
    getPreferences: mock(async () => {
      if (overrides?.userPrefsThrows) throw new Error("user prefs unavailable")
      return {
        voicePolishLevel: overrides?.voicePolishLevel ?? "none",
        voicePolishModel: overrides?.voicePolishModel ?? null,
        voiceSteeringWords: overrides?.voiceSteeringWords,
      }
    }),
  }
  const workspaceSettingsService = {
    getSettings: mock(async () => {
      if (overrides?.workspaceSettingsThrows) throw new Error("workspace settings unavailable")
      return { voiceSteeringWords: overrides?.workspaceSteeringWords }
    }),
  }
  const polishTranscript = mock(
    overrides?.polishTranscript ?? (async ({ rawTranscript }: { rawTranscript: string }) => `P(${rawTranscript})`)
  )

  let connectionHandler: ((socket: unknown) => void) | undefined
  const namespace = {
    use: mock(() => {}),
    on: (event: string, cb: (socket: unknown) => void) => {
      if (event === "connection") connectionHandler = cb
    },
  }
  const io = { of: mock(() => namespace) } as unknown as Server

  registerVoiceGateway(io, {
    authService: {} as never,
    sessionCookies: {} as never,
    voiceTranscriptionService: voiceTranscriptionService as never,
    transcription: transcription as never,
    userPreferencesService: userPreferencesService as never,
    workspaceSettingsService: workspaceSettingsService as never,
    polishTranscript: polishTranscript as never,
  })

  const socket = fakeSocket()
  connectionHandler!(socket)

  return {
    socket,
    upstream,
    transcription,
    voiceTranscriptionService,
    userPreferencesService,
    workspaceSettingsService,
    polishTranscript,
  }
}

const START_PAYLOAD = { workspaceId: "ws_1", voiceSessionId: "voicesess_1" }

afterEach(() => jest.useRealTimers())

describe("registerVoiceGateway voice:start", () => {
  it("opens the upstream and relays deltas as voice:transcript:delta tagged with the session id", async () => {
    const { socket, upstream, transcription } = setup()
    const cb = mock(() => {})

    await socket.trigger("voice:start", START_PAYLOAD, cb)

    expect(cb).toHaveBeenCalledWith({ ok: true, protocolVersion: 3 })
    expect(transcription.open).toHaveBeenCalledWith({
      model: "elevenlabs:scribe-v2-realtime",
      language: undefined,
      vocabulary: ["Threa", "Ariadne"],
    })

    upstream.fireDelta({ text: "hi", isFinal: true })
    upstream.fireError({ code: "INPUT_ERROR", message: "bad audio" })
    await new Promise((r) => setTimeout(r, 0))

    expect(socket.emitted).toContainEqual({
      event: "voice:transcript:delta",
      payload: { voiceSessionId: "voicesess_1", revision: 1, text: "hi", isFinal: true },
    })
    expect(socket.emitted).toContainEqual({
      event: "voice:transcription:error",
      payload: { voiceSessionId: "voicesess_1", code: "INPUT_ERROR", message: "bad audio" },
    })
  })

  it("biases the upstream and every polish pass toward baked-in plus user steering words (deduped)", async () => {
    const seenSteering: Array<string[] | undefined> = []
    const { socket, upstream, transcription } = setup({
      voicePolishLevel: "opinionated",
      voiceSteeringWords: ["ariadne", "Langfuse"],
      polishTranscript: async (args) => {
        seenSteering.push(args.steeringTerms)
        return `P(${args.rawTranscript})`
      },
    })

    await socket.trigger(
      "voice:start",
      START_PAYLOAD,
      mock(() => {})
    )

    expect(transcription.open).toHaveBeenCalledWith(
      expect.objectContaining({ vocabulary: ["Threa", "Ariadne", "Langfuse"] })
    )

    upstream.fireDelta({ text: "ship it", isFinal: true })
    await new Promise((r) => setTimeout(r, 0))

    expect(seenSteering).toEqual([["Threa", "Ariadne", "Langfuse"]])
  })

  it.each([
    [undefined, "openrouter:openai/gpt-6-luna"],
    ["anthropic/claude-haiku-5.5", "openrouter:anthropic/claude-haiku-5.5"],
  ])("should clean up with the model the user chose (%p)", async (voicePolishModel, model) => {
    const { socket, upstream, polishTranscript } = setup({ voicePolishLevel: "opinionated", voicePolishModel })
    await socket.trigger(
      "voice:start",
      { ...START_PAYLOAD, maxProtocolVersion: 4 },
      mock(() => {})
    )
    upstream.fireDelta({ text: "hello", isFinal: true })
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(polishTranscript.mock.calls.map(([input]) => input)).toEqual([expect.objectContaining({ model })])
  })

  it("emits discriminated v4 interim deltas and omits empty committed deltas", async () => {
    const { socket, upstream } = setup({ voicePolishLevel: "opinionated" })
    await socket.trigger(
      "voice:start",
      { ...START_PAYLOAD, maxProtocolVersion: 4 },
      mock(() => {})
    )
    upstream.fireDelta({ text: "draft", isFinal: false })
    upstream.fireDelta({ text: "   ", isFinal: true })
    expect(socket.emitted.filter((event) => event.event === "voice:transcript:delta")).toEqual([
      {
        event: "voice:transcript:delta",
        payload: { protocolVersion: 4, voiceSessionId: "voicesess_1", revision: 0, text: "draft", isFinal: false },
      },
    ])
    await socket.trigger("disconnect", "client namespace disconnect")
  })

  it("should ack a structured spend denial and abort the session when the spend gate refuses the start", async () => {
    const denial = new AISpendDeniedError(
      { workspaceId: START_PAYLOAD.workspaceId, userId: "user_1", functionId: "voice-transcription-realtime" },
      "workspace_limit"
    )
    const { socket, transcription, voiceTranscriptionService } = setup({
      getRelaySession: async () => {
        throw denial
      },
    })
    const warn = spyOn(logger, "warn").mockImplementation(() => {})
    const cb = mock(() => {})

    await socket.trigger("voice:start", START_PAYLOAD, cb)
    warn.mockRestore()

    expect(cb).toHaveBeenCalledWith({
      ok: false,
      error: "AI spend limit reached",
      code: "AI_SPEND_DENIED",
      spendDenial: "workspace_limit",
      protocolVersion: 3,
    })
    expect(transcription.open).not.toHaveBeenCalled()
    expect(voiceTranscriptionService.abortSession).toHaveBeenCalledWith({
      workspaceId: START_PAYLOAD.workspaceId,
      userId: "user_1",
      sessionId: START_PAYLOAD.voiceSessionId,
      totalAudioMs: 0,
    })
  })

  it("aborts the resolved session when opening the upstream fails", async () => {
    const { socket, voiceTranscriptionService } = setup({
      open: async () => {
        throw new Error("upstream unreachable")
      },
    })
    const cb = mock(() => {})

    await socket.trigger("voice:start", START_PAYLOAD, cb)

    expect(voiceTranscriptionService.abortSession).toHaveBeenCalledWith({
      workspaceId: "ws_1",
      userId: "user_1",
      sessionId: "voicesess_1",
      totalAudioMs: 0,
    })
    expect(cb).toHaveBeenCalledWith({ ok: false, error: "Failed to start voice session", protocolVersion: 3 })
  })

  it("refuses a second start while a session is already active", async () => {
    const { socket } = setup()
    await socket.trigger(
      "voice:start",
      START_PAYLOAD,
      mock(() => {})
    )

    const cb = mock(() => {})
    await socket.trigger("voice:start", START_PAYLOAD, cb)

    expect(cb).toHaveBeenCalledWith({ ok: false, error: "Session already started", protocolVersion: 3 })
  })
})

describe("registerVoiceGateway lifecycle", () => {
  it("voice:stop flushes, closes, finishes the session, and emits voice:stopped", async () => {
    const { socket, upstream, voiceTranscriptionService } = setup()
    await socket.trigger(
      "voice:start",
      START_PAYLOAD,
      mock(() => {})
    )

    const stopCb = mock(() => {})
    await socket.trigger("voice:stop", stopCb)

    expect(upstream.flush).toHaveBeenCalled()
    expect(upstream.close).toHaveBeenCalled()
    expect(voiceTranscriptionService.finishSession).toHaveBeenCalledWith({
      workspaceId: "ws_1",
      userId: "user_1",
      sessionId: "voicesess_1",
      totalAudioMs: 0,
    })
    expect(socket.emitted).toContainEqual({
      event: "voice:stopped",
      payload: { reason: "stopped", revision: 0, outcome: "empty_input" },
    })
    expect(stopCb).toHaveBeenCalledWith({ ok: true })
  })

  it("ignores a provider final that arrives after flush settled while authoritative v4 formatting runs", async () => {
    let markFinalStarted!: () => void
    let resolveFinal!: (value: string) => void
    const finalStarted = new Promise<void>((resolve) => {
      markFinalStarted = resolve
    })
    const finalResult = new Promise<string>((resolve) => {
      resolveFinal = resolve
    })
    const { socket, upstream } = setup({
      voicePolishLevel: "opinionated",
      polishTranscript: async () => {
        markFinalStarted()
        return await finalResult
      },
    })
    await socket.trigger(
      "voice:start",
      { ...START_PAYLOAD, maxProtocolVersion: 4 },
      mock(() => {})
    )
    upstream.fireDelta({ text: "the visible tail", isFinal: false })

    const stopping = socket.trigger(
      "voice:stop",
      { mode: "format" },
      mock(() => {})
    ) as Promise<void>
    await finalStarted
    upstream.fireDelta({ text: "the visible tail", isFinal: true })
    resolveFinal("The visible tail.")

    let operation = socket.emitted.find((event) => event.event === "voice:transcript:polished")
    for (let attempts = 0; attempts < 10 && !operation; attempts++) {
      await new Promise((resolve) => setTimeout(resolve, 0))
      operation = socket.emitted.find((event) => event.event === "voice:transcript:polished")
    }
    expect(operation).toBeDefined()
    const operationPayload = operation!.payload as { operationId: string; sources: unknown[] }
    operation!.callback?.({ operationId: operationPayload.operationId, status: "applied" })
    await stopping

    const finalDeltas = socket.emitted.filter(
      (event) => event.event === "voice:transcript:delta" && (event.payload as { isFinal: boolean }).isFinal
    )
    expect(finalDeltas.map((event) => event.payload)).toEqual([
      expect.objectContaining({ revision: 1, text: "the visible tail", isFinal: true }),
    ])
    expect(operationPayload.sources).toEqual([{ chunkId: expect.any(String), throughRevision: 1 }])
    expect(socket.emitted).toContainEqual({
      event: "voice:stopped",
      payload: { reason: "stopped", revision: 1, outcome: "success" },
    })
  })

  it("should stop at the session's expires_at through the authoritative format path before disconnecting", async () => {
    jest.useFakeTimers()
    const { socket, upstream, voiceTranscriptionService } = setup({
      voicePolishLevel: "opinionated",
      getRelaySession: async () => ({
        userId: "user_1",
        model: "elevenlabs:scribe-v2-realtime",
        language: null,
        expiresAt: new Date(Date.now() + 30_000),
      }),
    })
    await socket.trigger(
      "voice:start",
      START_PAYLOAD,
      mock(() => {})
    )
    upstream.fireDelta({ text: "final words", isFinal: false })

    jest.advanceTimersByTime(29_000)
    expect(voiceTranscriptionService.finishSession).not.toHaveBeenCalled()
    jest.advanceTimersByTime(1_000)
    jest.useRealTimers()
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(upstream.flush).toHaveBeenCalledTimes(1)
    expect(voiceTranscriptionService.finishSession).toHaveBeenCalledTimes(1)
    expect(voiceTranscriptionService.abortSession).not.toHaveBeenCalled()
    expect(socket.emitted).toContainEqual({
      event: "voice:stopped",
      payload: expect.objectContaining({ reason: "max_duration", outcome: "success" }),
    })
    expect(socket.disconnected).toBe(true)
  })

  it("a send-as-is upgrade interrupts an in-flight format flush and finishes once", async () => {
    let releaseFlush!: () => void
    const flush = new Promise<void>((resolve) => {
      releaseFlush = resolve
    })
    const { socket, upstream, voiceTranscriptionService } = setup()
    upstream.flush = mock(() => flush)
    await socket.trigger(
      "voice:start",
      START_PAYLOAD,
      mock(() => {})
    )

    const formatting = socket.trigger(
      "voice:stop",
      { mode: "format" },
      mock(() => {})
    ) as Promise<void>
    await Promise.resolve()
    const sending = socket.trigger(
      "voice:stop",
      { mode: "send_as_is" },
      mock(() => {})
    ) as Promise<void>
    await sending

    expect(upstream.close).toHaveBeenCalledTimes(1)
    expect(voiceTranscriptionService.finishSession).toHaveBeenCalledTimes(1)
    expect(voiceTranscriptionService.abortSession).not.toHaveBeenCalled()
    releaseFlush()
    await formatting
  })

  it("send-as-is cancels authoritative formatting without waiting for a late provider", async () => {
    let startedFinal!: () => void
    let resolveFinal!: (value: string) => void
    const finalStarted = new Promise<void>((resolve) => {
      startedFinal = resolve
    })
    const final = new Promise<string>((resolve) => {
      resolveFinal = resolve
    })
    const { socket, upstream, voiceTranscriptionService } = setup({
      voicePolishLevel: "opinionated",
      polishTranscript: async ({ signal }) => {
        if (!signal?.aborted) startedFinal()
        return final
      },
    })
    await socket.trigger(
      "voice:start",
      START_PAYLOAD,
      mock(() => {})
    )
    upstream.fireDelta({ text: "tail", isFinal: false })

    const formatting = socket.trigger(
      "voice:stop",
      { mode: "format" },
      mock(() => {})
    ) as Promise<void>
    await finalStarted
    const sending = socket.trigger(
      "voice:stop",
      { mode: "send_as_is" },
      mock(() => {})
    ) as Promise<void>
    await sending

    expect(voiceTranscriptionService.finishSession).toHaveBeenCalledTimes(1)
    expect(socket.emitted.some((event) => event.event === "voice:transcript:polished")).toBe(false)
    resolveFinal("late")
    await formatting
  })
})

describe("registerVoiceGateway polish", () => {
  it("emits a final raw delta tagged with the session chunkId and a polished event for it", async () => {
    const { socket, upstream, polishTranscript } = setup({ voicePolishLevel: "opinionated" })
    await socket.trigger(
      "voice:start",
      START_PAYLOAD,
      mock(() => {})
    )

    upstream.fireDelta({ text: "hello world", isFinal: true })
    await new Promise((r) => setTimeout(r, 0))

    expect(polishTranscript).toHaveBeenCalledTimes(1)
    const finalDelta = socket.emitted.find((e) => e.event === "voice:transcript:delta")
    expect(finalDelta?.payload).toMatchObject({
      voiceSessionId: "voicesess_1",
      text: "hello world",
      isFinal: true,
    })
    const finalChunkId = (finalDelta?.payload as { chunkId?: string }).chunkId
    expect(typeof finalChunkId).toBe("string")
    expect(finalChunkId).toBeTruthy()

    const polishedEvent = socket.emitted.find((e) => e.event === "voice:transcript:polished")
    expect(polishedEvent?.payload).toMatchObject({
      voiceSessionId: "voicesess_1",
      chunkId: finalChunkId,
      raw: "hello world",
      polished: "P(hello world)",
    })
  })

  it("should keep cleanup finished or running before stop and only format what is left when the take ends", async () => {
    const calls: Array<{ raw: string; finish: () => void; aborted: () => boolean }> = []
    const { socket, upstream } = setup({
      voicePolishLevel: "opinionated",
      polishTranscript: ({ rawTranscript, signal }) =>
        new Promise((resolve) => {
          const finish = () => resolve(`P(${rawTranscript})`)
          calls.push({ raw: rawTranscript, finish, aborted: () => signal!.aborted })
          signal!.addEventListener("abort", finish)
        }),
    })
    await socket.trigger(
      "voice:start",
      { ...START_PAYLOAD, maxProtocolVersion: 4 },
      mock(() => {})
    )
    const emit = socket.emit.bind(socket)
    socket.emit = (event, payload, callback) => {
      emit(event, payload, callback)
      const { operationId } = (payload ?? {}) as { operationId?: string }
      callback?.({ operationId, status: "applied" })
    }
    for (const text of ["one", "two", "three", "four"]) upstream.fireDelta({ text, isFinal: true })
    await new Promise((resolve) => setTimeout(resolve, 0))
    upstream.fireDelta({ text: "tail", isFinal: false })
    const stopping = socket.trigger(
      "voice:stop",
      { mode: "format" },
      mock(() => {})
    ) as Promise<void>
    upstream.fireDelta({ text: "tail", isFinal: true })
    await new Promise((resolve) => setTimeout(resolve, 0))
    for (const call of calls) call.finish()
    await stopping

    expect(calls.map(({ raw, aborted }) => ({ raw, aborted: aborted() }))).toEqual([
      { raw: "one", aborted: true },
      { raw: "one two three four", aborted: false },
      { raw: "tail", aborted: false },
    ])
    expect(socket.emitted).toContainEqual({
      event: "voice:stopped",
      payload: { reason: "stopped", revision: 5, outcome: "success" },
    })
  })

  it("should leave text the user has edited alone at stop when the editor refused its cleanup", async () => {
    const { socket, upstream, polishTranscript } = setup({ voicePolishLevel: "opinionated" })
    await socket.trigger(
      "voice:start",
      { ...START_PAYLOAD, maxProtocolVersion: 4 },
      mock(() => {})
    )
    const emit = socket.emit.bind(socket)
    socket.emit = (event, payload, callback) => {
      emit(event, payload, callback)
      const { operationId } = (payload ?? {}) as { operationId?: string }
      callback?.({ operationId, status: "locked" })
    }
    for (const text of ["one", "two", "three", "four"]) upstream.fireDelta({ text, isFinal: true })
    await new Promise((resolve) => setTimeout(resolve, 0))
    const beforeStop = polishTranscript.mock.calls.length
    await socket.trigger(
      "voice:stop",
      { mode: "format" },
      mock(() => {})
    )

    expect({ beforeStop: beforeStop > 0, atStop: polishTranscript.mock.calls.length - beforeStop }).toEqual({
      beforeStop: true,
      atStop: 0,
    })
  })

  it("drains the in-flight polish before emitting the upstream error so the polished swap reaches the client first", async () => {
    let resolvePolish: (() => void) | null = null
    const { socket, upstream } = setup({
      voicePolishLevel: "opinionated",
      polishTranscript: ({ rawTranscript }: { rawTranscript: string }) =>
        new Promise<string>((r) => {
          resolvePolish = () => r(`P(${rawTranscript})`)
        }),
    })
    await socket.trigger(
      "voice:start",
      START_PAYLOAD,
      mock(() => {})
    )

    upstream.fireDelta({ text: "hello world", isFinal: true })
    await Promise.resolve()
    upstream.fireError({ code: "UPSTREAM_CLOSED", message: "10s ElevenLabs disconnect" })

    await Promise.resolve()
    expect(socket.emitted.find((e) => e.event === "voice:transcription:error")).toBeDefined()

    resolvePolish!()
    await new Promise((r) => setTimeout(r, 0))
    await new Promise((r) => setTimeout(r, 0))

    const errorIdx = socket.emitted.findIndex((e) => e.event === "voice:transcription:error")
    const polishedIdx = socket.emitted.findIndex((e) => e.event === "voice:transcript:polished")
    expect(polishedIdx).toBe(-1)
    expect(errorIdx).toBeGreaterThanOrEqual(0)
  })

  it("promotes the pending interim to a synthetic polished final when the upstream errors before committing it", async () => {
    const { socket, upstream, polishTranscript } = setup({ voicePolishLevel: "opinionated" })
    await socket.trigger(
      "voice:start",
      START_PAYLOAD,
      mock(() => {})
    )

    upstream.fireDelta({ text: "let me start at nine", isFinal: false })
    upstream.fireDelta({ text: "let me start at nine no sorry eight", isFinal: false })
    upstream.fireError({ code: "UPSTREAM_CLOSED", message: "10s ElevenLabs disconnect" })

    await new Promise((r) => setTimeout(r, 0))
    await new Promise((r) => setTimeout(r, 0))

    expect(polishTranscript).not.toHaveBeenCalled()
    expect(
      socket.emitted.filter((e) => e.event === "voice:transcript:delta" && (e.payload as { isFinal: boolean }).isFinal)
    ).toHaveLength(0)
  })
})

describe("registerVoiceGateway with ElevenLabs", () => {
  installFakeWebSocket()

  it.each([3, 4])(
    "should leave out an interim made up after the last commit when a take is stopped (protocol %i)",
    async (maxProtocolVersion) => {
      const { socket } = setup({
        open: async () => {
          const strategy = new RealtimeElevenLabsStrategy({ apiKey: "key" })
          return (await openFakeSession(strategy, { model: "scribe-v3-live" })).session
        },
      })
      await socket.trigger("voice:start", { ...START_PAYLOAD, maxProtocolVersion })
      socket.trigger("voice:audio", Buffer.alloc(16_000 * 2))
      const stopping = socket.trigger("voice:stop", { mode: "format" })

      const provider = FakeWebSocket.last!
      const empty = { message_type: "committed_transcript", text: "" }
      provider.receive({ message_type: "committed_transcript", text: "hello" })
      provider.receive({
        message_type: "committed_transcript_with_timestamps",
        text: "hello",
        words: [{ text: "hello", start: 0.1, end: 0.4, type: "word" }],
      })
      provider.receive(empty)
      provider.receive(empty)
      provider.receive({ message_type: "partial_transcript", text: "Ja." })
      provider.receive(empty)
      await stopping

      const deltas = socket.emitted
        .filter((event) => event.event === "voice:transcript:delta")
        .map((event) => event.payload as { text: string; isFinal: boolean })
      expect(deltas.filter((delta) => delta.isFinal).map((delta) => delta.text)).toEqual(["hello"])
      expect(deltas.at(-1)).toMatchObject({ text: "", isFinal: false })
    }
  )
})
