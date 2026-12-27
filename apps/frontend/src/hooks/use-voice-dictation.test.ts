import { toast } from "sonner"
import { act, renderHook, waitFor } from "@testing-library/react"
import { beforeEach, describe, it, expect, onTestFinished, vi } from "vitest"
import {
  VOICE_POLISH_FINAL_DEADLINE_MS,
  VOICE_PROVIDER_FLUSH_WAIT_MS,
  type JSONContent,
  type VoiceStartAck,
} from "@threahq/types"
import {
  friendlyTranscriptionError,
  shouldWarnNoAudio,
  NO_AUDIO_INITIAL_WAIT_MS,
  NO_AUDIO_SILENCE_WAIT_MS,
  useVoiceDictation,
  VOICE_CONNECT_TIMEOUT_MS,
} from "./use-voice-dictation"

class FakeSocket {
  handlers = new Map<string, (...args: unknown[]) => void>()
  startPayloads: unknown[] = []
  sent: string[] = []
  stopCallbacks: Array<() => void> = []
  stopPayloads: unknown[] = []
  disconnected = false
  timeoutMs: number | null = null
  constructor(
    private readonly ack: VoiceStartAck,
    readonly url: string
  ) {}
  on(event: string, callback: (...args: unknown[]) => void) {
    this.handlers.set(event, callback)
    return this
  }
  emit(event: string, ...args: unknown[]) {
    if (event === "voice:audio") this.sent.push(`audio ${String(args[0])}`)
    if (event === "voice:stop") this.sent.push(`stop ${(args[0] as { mode: string }).mode}`)
    if (event === "voice:start") {
      this.startPayloads.push(args[0])
      ;(args[1] as (ack: VoiceStartAck) => void)(this.ack)
    }
    if (event === "voice:stop") {
      this.stopPayloads.push(args[0])
      const callback = args.at(-1)
      if (typeof callback === "function") {
        this.stopCallbacks.push(callback as () => void)
        if (this.timeoutMs !== null) setTimeout(callback as () => void, this.timeoutMs)
      }
    }
    return this
  }
  timeout(ms: number) {
    this.timeoutMs = ms
    return this
  }
  disconnect() {
    this.disconnected = true
    return this
  }
  fire(event: string, ...args: unknown[]) {
    this.handlers.get(event)?.(...args)
  }
}

class FakeAudioContext {
  state = "running"
  destination = {}
  audioWorklet = { addModule: async () => {} }
  onstatechange: (() => void) | null = null
  resume = async () => {}
  close = async () => {}
  createMediaStreamSource = () => ({ connect: () => {} })
  createGain = () => ({ gain: { value: 0 }, connect: () => {} })
  createAnalyser = () => ({
    fftSize: 1024,
    smoothingTimeConstant: 0,
    disconnect: () => {},
    getByteTimeDomainData: () => {},
  })
}

class FakeWorklet {
  static current: FakeWorklet
  port: { close: () => void; onmessage: ((event: { data: unknown }) => void) | null } = {
    close: () => {},
    onmessage: null,
  }
  constructor() {
    FakeWorklet.current = this
  }
  connect() {}
  disconnect() {}
}

const stream = {
  getAudioTracks: () => [{ label: "Test mic", onmute: null, onunmute: null }],
  getTracks: () => [{ stop: () => {} }],
}

const paragraph = (text: string): JSONContent => ({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
})

function contentText(contentJson: JSONContent): string {
  return `${contentJson.text ?? ""}${(contentJson.content ?? []).map(contentText).join("")}`
}

beforeEach(() => {
  localStorage.setItem("threa-ws-config:ws_1", JSON.stringify({ region: "test", wsUrl: "https://voice.test" }))
  Object.defineProperty(window, "AudioContext", { configurable: true, value: FakeAudioContext })
  Object.defineProperty(globalThis, "AudioWorkletNode", { configurable: true, value: FakeWorklet })
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: { getUserMedia: async () => stream },
  })
  vi.stubGlobal("requestAnimationFrame", () => 1)
  vi.stubGlobal("cancelAnimationFrame", () => {})
})

function hookHarness(acks: VoiceStartAck[], callbacks: Partial<Parameters<typeof useVoiceDictation>[0]> = {}) {
  const sockets: FakeSocket[] = []
  let session = 0
  const abortSession = vi.fn(async () => {})
  const dependencies = {
    createSocket: ((url: string) => {
      const socket = new FakeSocket(acks[sockets.length], url)
      sockets.push(socket)
      return socket
    }) as never,
    createSession: vi.fn(async () => ({
      voiceSessionId: `voicesess_${++session}`,
      model: "test",
      provider: "test",
      region: "test",
      expiresAt: "later",
      maxDurationMs: 600_000,
    })),
    abortSession,
  }
  const committed = vi.fn()
  const rendered = renderHook(() =>
    useVoiceDictation({ workspaceId: "ws_1", onCommittedText: committed, dependencies, ...callbacks })
  )
  const holdSession = () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    const createSession = dependencies.createSession.getMockImplementation()!
    dependencies.createSession.mockImplementationOnce(async () => {
      await gate
      return createSession()
    })
    return () => release()
  }
  return { ...rendered, sockets, committed, abortSession, dependencies, holdSession }
}

const speak = (frame: string) => FakeWorklet.current.port.onmessage?.({ data: frame })

describe("useVoiceDictation lifecycle", () => {
  it("should show which AI limit stopped dictation when the start ack carries a spend denial", async () => {
    const harness = hookHarness([
      {
        ok: false,
        error: "AI spend limit reached",
        code: "AI_SPEND_DENIED",
        spendDenial: "operator_disabled",
        protocolVersion: 4,
      },
    ])
    act(() => harness.result.current.start())
    await waitFor(() => expect(harness.result.current.state).toBe("error"))
    expect(harness.result.current.error).toBe("AI turned off by Threa")
  })

  it("flushes visible interim before a terminal provider outcome locks tracking", async () => {
    const order: string[] = []
    const inserted = vi.fn(() => {
      order.push("insert")
      return true
    })
    const lockAll = vi.fn(() => order.push("lock"))
    const harness = hookHarness([{ ok: true, protocolVersion: 3 }], {
      onPolishedChunkInserted: inserted,
      onLockAllChunks: lockAll,
    })
    act(() => harness.result.current.start())
    await waitFor(() => expect(harness.result.current.state).toBe("recording"))
    lockAll.mockClear()
    order.length = 0
    act(() => {
      harness.sockets[0].fire("voice:transcript:delta", {
        voiceSessionId: "voicesess_1",
        revision: 1,
        text: "keep this tail",
        isFinal: false,
      })
      harness.sockets[0].fire("voice:stopped", {
        reason: "stopped",
        revision: 1,
        outcome: "provider_error",
      })
    })

    expect(order).toEqual(["insert", "lock"])
    expect(inserted).toHaveBeenCalledOnce()
    expect(inserted).toHaveBeenCalledWith({
      chunkId: "local_recovery_1",
      contentJson: {
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text: "keep this tail" }] }],
      },
    })
    expect(harness.result.current.interimText).toBe("")
    expect(harness.result.current.state).toBe("idle")
  })

  it("commits visible interim when scope navigation unmounts the active take", async () => {
    const inserted = vi.fn(() => true)
    const harness = hookHarness([{ ok: true, protocolVersion: 3 }], { onPolishedChunkInserted: inserted })
    act(() => harness.result.current.start())
    await waitFor(() => expect(harness.result.current.state).toBe("recording"))
    act(() =>
      harness.sockets[0].fire("voice:transcript:delta", {
        voiceSessionId: "voicesess_1",
        revision: 1,
        text: "keep this across navigation",
        isFinal: false,
      })
    )

    harness.unmount()

    expect(inserted).toHaveBeenCalledOnce()
    expect(inserted).toHaveBeenCalledWith({
      chunkId: "local_recovery_1",
      contentJson: {
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text: "keep this across navigation" }] }],
      },
    })
  })

  it("keeps explicit abort as the only terminal path that discards interim", async () => {
    const inserted = vi.fn()
    const harness = hookHarness([{ ok: true, protocolVersion: 3 }], { onPolishedChunkInserted: inserted })
    act(() => harness.result.current.start())
    await waitFor(() => expect(harness.result.current.state).toBe("recording"))
    act(() => {
      harness.sockets[0].fire("voice:transcript:delta", {
        voiceSessionId: "voicesess_1",
        revision: 1,
        text: "discard intentionally",
        isFinal: false,
      })
      harness.result.current.abort()
    })

    expect(inserted).not.toHaveBeenCalled()
    expect(harness.committed).not.toHaveBeenCalled()
    expect(harness.sockets[0].stopPayloads).toEqual([{ mode: "abort" }])
  })

  it("preserves failed tracked final and interim insertions once and ACKs unavailable v4 sources missing", async () => {
    const inserted = vi.fn(() => false)
    const harness = hookHarness([{ ok: true, protocolVersion: 4 }], { onPolishedChunkInserted: inserted })
    act(() => harness.result.current.start())
    await waitFor(() => expect(harness.result.current.state).toBe("recording"))
    const contentJson: JSONContent = {
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text: "final" }] }],
    }
    act(() =>
      harness.sockets[0].fire("voice:transcript:delta", {
        protocolVersion: 4,
        voiceSessionId: "voicesess_1",
        revision: 1,
        text: "final",
        isFinal: true,
        chunkId: "a",
        contentJson,
      })
    )
    const acknowledgements: unknown[] = []
    act(() =>
      harness.sockets[0].fire(
        "voice:transcript:polished",
        {
          protocolVersion: 4,
          operationId: "missing-operation",
          voiceSessionId: "voicesess_1",
          authoritative: true,
          resultChunkId: "a",
          throughRevision: 1,
          sources: [{ chunkId: "a", throughRevision: 1 }],
          raw: "final",
          polished: "Final.",
          rawContentJson: contentJson,
          polishedContentJson: contentJson,
        },
        (ack: unknown) => acknowledgements.push(ack)
      )
    )
    act(() =>
      harness.sockets[0].fire("voice:transcript:delta", {
        protocolVersion: 4,
        voiceSessionId: "voicesess_1",
        revision: 2,
        text: "interim",
        isFinal: false,
        chunkId: "b",
        contentJson,
      })
    )
    act(() => harness.result.current.prepareSendAsIs())

    expect(harness.committed.mock.calls.map(([text]) => text)).toEqual(["final", "interim"])
    expect(acknowledgements).toEqual([{ operationId: "missing-operation", status: "missing" }])
  })

  it("ACKs a changed source revision stale without invoking the editor", async () => {
    const replaced = vi.fn(() => "applied" as const)
    const harness = hookHarness([{ ok: true, protocolVersion: 4 }], {
      onPolishedChunkInserted: () => true,
      onChunksReplace: replaced,
    })
    act(() => harness.result.current.start())
    await waitFor(() => expect(harness.result.current.state).toBe("recording"))
    act(() => {
      for (const [revision, text] of [
        [1, "first"],
        [2, "newer"],
      ] as const)
        harness.sockets[0].fire("voice:transcript:delta", {
          protocolVersion: 4,
          voiceSessionId: "voicesess_1",
          revision,
          text,
          isFinal: true,
          chunkId: "a",
          contentJson: paragraph(text),
        })
    })
    const acknowledgements: unknown[] = []
    act(() =>
      harness.sockets[0].fire(
        "voice:transcript:polished",
        {
          protocolVersion: 4,
          operationId: "stale-operation",
          voiceSessionId: "voicesess_1",
          authoritative: false,
          resultChunkId: "a",
          throughRevision: 1,
          sources: [{ chunkId: "a", throughRevision: 1 }],
          raw: "first",
          polished: "First.",
          rawContentJson: paragraph("first"),
          polishedContentJson: paragraph("First."),
        },
        (ack: unknown) => acknowledgements.push(ack)
      )
    )

    expect({ acknowledgements, editorCalls: replaced.mock.calls }).toEqual({
      acknowledgements: [{ operationId: "stale-operation", status: "stale" }],
      editorCalls: [],
    })
  })

  it("appends alias-chain deltas once and keeps canonical raw and polished whitespace in sync", async () => {
    const inserted = vi.fn((_args: { chunkId: string; afterChunkId?: string; contentJson: JSONContent }) => true)
    const swapped = vi.fn((_args: { chunkId: string; contentJson: JSONContent }) => true)
    const replaced = vi.fn(() => "applied" as const)
    const harness = hookHarness([{ ok: true, protocolVersion: 4 }], {
      onPolishedChunkInserted: inserted,
      onChunksReplace: replaced,
      onChunkSwap: swapped,
    })
    act(() => harness.result.current.start())
    await waitFor(() => expect(harness.result.current.state).toBe("recording"))
    act(() =>
      harness.sockets[0].fire("voice:transcript:delta", {
        protocolVersion: 4,
        voiceSessionId: "voicesess_1",
        revision: 1,
        text: "base",
        isFinal: true,
        chunkId: "a",
        contentJson: paragraph("base"),
      })
    )
    const deliverOperation = (args: {
      operationId: string
      sourceId: string
      throughRevision: number
      resultChunkId: string
      raw: string
      polished: string
      rawContentJson: JSONContent
      polishedContentJson: JSONContent
    }) => {
      const { sourceId, ...operation } = args
      harness.sockets[0].fire("voice:transcript:polished", {
        protocolVersion: 4,
        voiceSessionId: "voicesess_1",
        authoritative: false,
        sources: [{ chunkId: sourceId, throughRevision: operation.throughRevision }],
        ...operation,
      })
    }
    act(() =>
      deliverOperation({
        operationId: "a-to-r",
        sourceId: "a",
        throughRevision: 1,
        resultChunkId: "r",
        raw: "base ",
        polished: "Polished ",
        rawContentJson: paragraph("base "),
        polishedContentJson: paragraph("Polished "),
      })
    )
    const tailDelta = {
      protocolVersion: 4,
      voiceSessionId: "voicesess_1",
      revision: 2,
      text: "tail",
      isFinal: true,
      chunkId: "a",
      contentJson: paragraph("tail"),
    } as const
    act(() => {
      harness.sockets[0].fire("voice:transcript:delta", tailDelta)
      harness.sockets[0].fire("voice:transcript:delta", tailDelta)
    })
    const firstRecord = harness.result.current.chunks.get("r")!
    expect({
      raw: firstRecord.raw,
      rawJson: contentText(firstRecord.rawContentJson!),
      polished: firstRecord.polished,
      polishedJson: contentText(firstRecord.polishedContentJson!),
    }).toEqual({ raw: "base tail", rawJson: "base tail", polished: "Polished tail", polishedJson: "Polished tail" })

    act(() =>
      deliverOperation({
        operationId: "r-to-s",
        sourceId: "r",
        throughRevision: 2,
        resultChunkId: "s",
        raw: "base tail",
        polished: "Polished tail",
        rawContentJson: paragraph("base tail"),
        polishedContentJson: paragraph("Polished tail"),
      })
    )
    act(() => {
      harness.sockets[0].fire("voice:transcript:delta", {
        ...tailDelta,
        revision: 3,
        text: "again",
        contentJson: paragraph("again"),
      })
      harness.sockets[0].fire("voice:transcript:delta", {
        ...tailDelta,
        revision: 4,
        text: "next",
        chunkId: "b",
        afterChunkId: "a",
        contentJson: paragraph("next"),
      })
    })

    const finalRecord = harness.result.current.chunks.get("s")!
    expect({
      raw: finalRecord.raw,
      rawJson: contentText(finalRecord.rawContentJson!),
      polished: finalRecord.polished,
      polishedJson: contentText(finalRecord.polishedContentJson!),
      insertions: inserted.mock.calls.map(([args]) => ({ chunkId: args.chunkId, afterChunkId: args.afterChunkId })),
    }).toEqual({
      raw: "base tail again",
      rawJson: "base tail again",
      polished: "Polished tail again",
      polishedJson: "Polished tail again",
      insertions: [
        { chunkId: "a", afterChunkId: undefined },
        { chunkId: "r", afterChunkId: undefined },
        { chunkId: "s", afterChunkId: undefined },
        { chunkId: "b", afterChunkId: "s" },
      ],
    })
    act(() => harness.result.current.setShowOriginal(true))
    expect(contentText(swapped.mock.calls.at(-1)![0].contentJson)).toBe("base tail again")
    act(() => harness.result.current.setShowOriginal(false))
    expect(contentText(swapped.mock.calls.at(-1)![0].contentJson)).toBe("Polished tail again")
  })

  it("negotiates v4, applies sealed per-source operations, and ACKs duplicate delivery exactly once", async () => {
    const inserted = vi.fn((_args: { chunkId: string }) => true)
    const replaced = vi.fn(() => "applied" as const)
    const acknowledgements: unknown[] = []
    const harness = hookHarness([{ ok: true, protocolVersion: 4 }], {
      onPolishedChunkInserted: inserted,
      onChunksReplace: replaced,
    })
    act(() => harness.result.current.start())
    await waitFor(() => expect(harness.result.current.state).toBe("recording"))
    expect(harness.sockets[0].startPayloads[0]).toMatchObject({ maxProtocolVersion: 4 })
    const contentJson = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "raw" }] }] }
    act(() => {
      harness.sockets[0].fire("voice:transcript:delta", {
        protocolVersion: 4,
        voiceSessionId: "voicesess_1",
        revision: 1,
        text: "raw",
        isFinal: true,
        chunkId: "a",
        contentJson,
      })
      harness.sockets[0].fire("voice:transcript:delta", {
        protocolVersion: 4,
        voiceSessionId: "voicesess_1",
        revision: 2,
        text: "newer other chunk",
        isFinal: true,
        chunkId: "b",
        afterChunkId: "a",
        contentJson,
      })
    })
    const operation = {
      protocolVersion: 4,
      operationId: "operation_1",
      voiceSessionId: "voicesess_1",
      authoritative: true,
      resultChunkId: "a",
      throughRevision: 1,
      sources: [{ chunkId: "a", throughRevision: 1 }],
      raw: "raw",
      polished: "polished",
      rawContentJson: contentJson,
      polishedContentJson: contentJson,
    } as const
    act(() => {
      harness.sockets[0].fire("voice:transcript:polished", operation, (ack: unknown) => acknowledgements.push(ack))
      harness.sockets[0].fire("voice:transcript:polished", operation, (ack: unknown) => acknowledgements.push(ack))
    })

    expect(inserted.mock.calls.map(([args]) => args.chunkId)).toEqual(["a", "b"])
    expect(replaced).toHaveBeenCalledTimes(1)
    expect(acknowledgements).toEqual([
      { operationId: "operation_1", status: "applied" },
      { operationId: "operation_1", status: "applied" },
    ])
  })

  it("should put /voice in the path before the region query when wsUrl carries ?region", async () => {
    localStorage.setItem(
      "threa-ws-config:ws_1",
      JSON.stringify({ region: "test", wsUrl: "https://voice.test/?region=eu-north" })
    )
    const harness = hookHarness([{ ok: true, protocolVersion: 4 }])
    act(() => harness.result.current.start())
    await waitFor(() => expect(harness.result.current.state).toBe("recording"))
    expect(harness.sockets.map((socket) => socket.url)).toEqual(["https://voice.test/voice?region=eu-north"])
  })

  it("should hold a format stop open past the backend flush barrier and final polish deadline", async () => {
    const harness = hookHarness([{ ok: true, protocolVersion: 4 }])
    act(() => harness.result.current.start())
    await waitFor(() => expect(harness.result.current.state).toBe("recording"))
    vi.useFakeTimers({ toFake: ["setTimeout"] })
    try {
      act(() => harness.result.current.stop())
      expect(harness.sockets[0].timeoutMs).toBeGreaterThan(
        VOICE_PROVIDER_FLUSH_WAIT_MS + VOICE_POLISH_FINAL_DEADLINE_MS
      )
    } finally {
      vi.useRealTimers()
    }
  })

  it.each([
    [
      "stop()",
      (harness: ReturnType<typeof hookHarness>) => {
        harness.result.current.stop()
        harness.sockets[0].stopCallbacks[0]()
      },
    ],
    [
      "the tab hiding",
      () => {
        vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden")
        document.dispatchEvent(new Event("visibilitychange"))
      },
    ],
  ])("should commit the visible interim when the take ends by %s", async (_, endTake) => {
    const inserted = vi.fn(() => true)
    const harness = hookHarness([{ ok: true, protocolVersion: 4 }], { onPolishedChunkInserted: inserted })
    act(() => harness.result.current.start())
    await waitFor(() => expect(harness.result.current.state).toBe("recording"))
    act(() =>
      harness.sockets[0].fire("voice:transcript:delta", {
        voiceSessionId: "voicesess_1",
        revision: 1,
        text: "the tail words",
        isFinal: false,
      })
    )
    vi.useFakeTimers({ toFake: ["setTimeout"] })
    try {
      act(() => endTake(harness))
      expect({ inserted: inserted.mock.calls, state: harness.result.current.state }).toEqual({
        inserted: [[{ chunkId: "local_recovery_1", contentJson: paragraph("the tail words") }]],
        state: "idle",
      })
    } finally {
      vi.useRealTimers()
      vi.restoreAllMocks()
    }
  })

  it("should create and resume a native-rate AudioContext before any await, auto-resume on suspend, and request raw getUserMedia audio", async () => {
    const contexts: RecordingAudioContext[] = []
    class RecordingAudioContext extends FakeAudioContext {
      readonly args: unknown[]
      resumes = 0
      constructor(...args: unknown[]) {
        super()
        this.args = args
        contexts.push(this)
      }
      resume = async () => {
        this.resumes++
      }
    }
    Object.defineProperty(window, "AudioContext", { configurable: true, value: RecordingAudioContext })
    const getUserMedia = vi.fn(async (_constraints: MediaStreamConstraints) => stream)
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia } })
    const harness = hookHarness([{ ok: true, protocolVersion: 4 }])

    act(() => harness.result.current.start())
    const beforeAnyAwait = contexts.map((context) => ({ args: context.args, resumes: context.resumes }))
    contexts[0].state = "suspended"
    contexts[0].onstatechange?.()
    const resumesAfterSuspend = contexts[0].resumes
    await waitFor(() => expect(harness.result.current.state).toBe("recording"))

    expect({ beforeAnyAwait, resumesAfterSuspend, getUserMedia: getUserMedia.mock.calls }).toEqual({
      beforeAnyAwait: [{ args: [], resumes: 1 }],
      resumesAfterSuspend: 2,
      getUserMedia: [
        [{ audio: { channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: false } }],
      ],
    })
  })

  it("should send speech captured before the connection in order, ahead of live audio, when the server acks", async () => {
    const harness = hookHarness([{ ok: true, protocolVersion: 4 }])
    const connect = harness.holdSession()
    act(() => harness.result.current.start())
    await waitFor(() => expect(harness.result.current.state).toBe("recording"))
    speak("one")
    speak("two")
    expect(harness.sockets).toEqual([])
    connect()
    await waitFor(() => expect(harness.sockets).toHaveLength(1))
    speak("three")

    expect(harness.sockets[0].sent).toEqual(["audio one", "audio two", "audio three"])
  })

  it("should deliver the whole take and then format it when stop lands before the server acks", async () => {
    const harness = hookHarness([{ ok: true, protocolVersion: 4 }])
    const connect = harness.holdSession()
    act(() => harness.result.current.start())
    await waitFor(() => expect(harness.result.current.state).toBe("recording"))
    speak("short take")
    act(() => harness.result.current.stop())
    expect(harness.result.current.state).toBe("stopping")
    connect()
    await waitFor(() => expect(harness.sockets[0]?.sent).toEqual(["audio short take", "stop format"]))
    act(() => harness.sockets[0].stopCallbacks[0]())

    expect({ state: harness.result.current.state, aborted: harness.abortSession.mock.calls }).toEqual({
      state: "idle",
      aborted: [],
    })
  })

  it("should keep the take and format it when the tab is hidden before the connection is up", async () => {
    const harness = hookHarness([{ ok: true, protocolVersion: 4 }])
    const connect = harness.holdSession()
    act(() => harness.result.current.start())
    await waitFor(() => expect(harness.result.current.state).toBe("recording"))
    speak("short take")
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden")
    act(() => void document.dispatchEvent(new Event("visibilitychange")))
    visibility.mockRestore()
    connect()

    await waitFor(() => expect(harness.sockets[0]?.sent).toEqual(["audio short take", "stop format"]))
  })

  it("should abort the late session when the take is aborted before it connects", async () => {
    const harness = hookHarness([{ ok: true, protocolVersion: 4 }])
    const connect = harness.holdSession()
    act(() => harness.result.current.start())
    await waitFor(() => expect(harness.result.current.state).toBe("recording"))
    act(() => harness.result.current.abort())
    connect()

    await waitFor(() => expect(harness.abortSession).toHaveBeenCalledWith("ws_1", "voicesess_1"))
    expect({ sockets: harness.sockets.length, state: harness.result.current.state }).toEqual({
      sockets: 0,
      state: "idle",
    })
  })

  it.each([
    {
      leave: "sent and the composer is cleared",
      act: (harness: ReturnType<typeof hookHarness>) => {
        act(() => harness.result.current.prepareSendAsIs())
        act(() => harness.result.current.abort())
      },
    },
    {
      leave: "sent while stop is waiting for the connection",
      act: (harness: ReturnType<typeof hookHarness>) => {
        act(() => harness.result.current.stop())
        act(() => harness.result.current.prepareSendAsIs())
      },
    },
    { leave: "left for another conversation", act: (harness: ReturnType<typeof hookHarness>) => harness.unmount() },
  ])(
    "should say once that the speech was not added when the draft is $leave before the take connects",
    async (step) => {
      const error = vi.spyOn(toast, "error").mockReturnValue("t1")
      onTestFinished(() => error.mockRestore())
      const harness = hookHarness([{ ok: true, protocolVersion: 4 }])
      harness.holdSession()
      act(() => harness.result.current.start())
      await waitFor(() => expect(harness.result.current.state).toBe("recording"))
      speak("lost")
      step.act(harness)

      expect(error.mock.calls.map(([message]) => message)).toEqual([
        "Dictation was still connecting, so what you said wasn't added",
      ])
    }
  )

  it("should keep the next take running when the previous take's stop answer arrives late", async () => {
    const harness = hookHarness([
      { ok: true, protocolVersion: 4 },
      { ok: true, protocolVersion: 4 },
    ])
    act(() => harness.result.current.start())
    await waitFor(() => expect(harness.sockets).toHaveLength(1))
    act(() => harness.result.current.stop())
    act(() => harness.result.current.prepareSendAsIs())
    act(() => harness.result.current.start())
    await waitFor(() => expect(harness.sockets).toHaveLength(2))
    act(() => harness.sockets[0].stopCallbacks[0]())

    expect(harness.result.current.state).toBe("recording")
  })

  it("should fail visibly when the connection never completes", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout"], shouldAdvanceTime: true })
    try {
      const harness = hookHarness([{ ok: true, protocolVersion: 4 }])
      harness.holdSession()
      act(() => harness.result.current.start())
      await waitFor(() => expect(harness.result.current.state).toBe("recording"))
      act(() => vi.advanceTimersByTime(VOICE_CONNECT_TIMEOUT_MS))
      expect({ state: harness.result.current.state, error: harness.result.current.error }).toEqual({
        state: "error",
        error: "Couldn't connect dictation",
      })
    } finally {
      vi.useRealTimers()
    }
  })

  it("should release the mic without creating a session when stop lands before getUserMedia resolves", async () => {
    const stopTrack = vi.fn()
    const gatedStream = {
      getAudioTracks: () => [{ label: "Test mic", onmute: null, onunmute: null }],
      getTracks: () => [{ stop: stopTrack }],
    }
    let releaseMic!: () => void
    const micGate = new Promise<void>((resolve) => (releaseMic = resolve))
    const getUserMedia = vi.fn(async () => {
      await micGate
      return gatedStream
    })
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia } })
    const harness = hookHarness([{ ok: true, protocolVersion: 4 }])

    act(() => harness.result.current.start())
    await waitFor(() => expect(getUserMedia).toHaveBeenCalled())
    act(() => harness.result.current.stop())
    releaseMic()

    await waitFor(() => expect(stopTrack).toHaveBeenCalledOnce())
    expect({
      sessions: harness.dependencies.createSession.mock.calls.length,
      sockets: harness.sockets.length,
      state: harness.result.current.state,
    }).toEqual({ sessions: 0, sockets: 0, state: "idle" })
  })
})

describe("friendlyTranscriptionError", () => {
  it("never echoes a raw provider string — unknown/leaky codes fall back to generic copy", () => {
    expect(friendlyTranscriptionError(undefined)).toBe("Dictation hit a problem")
    expect(friendlyTranscriptionError("ElevenLabs realtime closed (code 1000)")).toBe("Dictation hit a problem")
  })
})

describe("shouldWarnNoAudio — initial silence branch (peak still below floor)", () => {
  it("waits out the grace window — a take just starting is never silent enough to flag", () => {
    expect(shouldWarnNoAudio({ elapsedMs: 0, silenceMs: 0, peakLevel: 0 })).toBe(false)
    expect(
      shouldWarnNoAudio({
        elapsedMs: NO_AUDIO_INITIAL_WAIT_MS - 1,
        silenceMs: NO_AUDIO_INITIAL_WAIT_MS - 1,
        peakLevel: 0,
      })
    ).toBe(false)
  })
})

describe("shouldWarnNoAudio — lost-signal branch (peak above floor, was working)", () => {
  it("flags inputs that produced audio briefly and then went dead — the actual headphone-dropout case", () => {
    expect(shouldWarnNoAudio({ elapsedMs: 10_000, silenceMs: NO_AUDIO_SILENCE_WAIT_MS, peakLevel: 0.4 })).toBe(true)
    expect(shouldWarnNoAudio({ elapsedMs: 12_000, silenceMs: 7_000, peakLevel: 0.4 })).toBe(true)
  })
})
