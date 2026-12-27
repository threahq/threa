import { describe, expect, jest, test } from "bun:test"
import { VOICE_PROVIDER_FLUSH_WAIT_MS } from "@threahq/types"
import { installFakeWebSocket, openFakeSession } from "./fake-web-socket.test-helper"
import { RealtimeAssemblyAiStrategy } from "./realtime-assemblyai"

installFakeWebSocket()

const open = (vocabulary?: string[]) =>
  openFakeSession(new RealtimeAssemblyAiStrategy({ apiKey: "secret-key" }), {
    model: "assemblyai-stt-3-7-realtime",
    vocabulary,
  })

describe("RealtimeAssemblyAiStrategy", () => {
  test("should connect with the model, steering terms and key when a session opens", async () => {
    const { socket } = await open(["Threa", " ", "x".repeat(51)])

    expect(Object.fromEntries(socket.params)).toEqual({
      sample_rate: "16000",
      encoding: "pcm_s16le",
      speech_model: "assemblyai-stt-3-7-realtime",
      keyterms_prompt: '["Threa"]',
    })
    expect(socket.options).toEqual({ headers: { Authorization: "secret-key" } })
  })

  test("should replace the interim text until the turn ends when turns arrive", async () => {
    const { socket, deltas } = await open()

    socket.receive({ type: "Turn", transcript: "hello", end_of_turn: false })
    socket.receive({ type: "Turn", transcript: "Hello there.", end_of_turn: true })
    socket.receive({ type: "Turn", transcript: "", end_of_turn: true })

    expect(deltas).toEqual([
      { text: "hello", isFinal: false },
      { text: "Hello there.", isFinal: true },
    ])
  })

  test("should deliver the last turn and end cleanly when the take is flushed", async () => {
    const { session, socket, deltas, errors } = await open()

    const flushed = session.flush()
    expect(socket.sent.at(-1)).toBe('{"type":"Terminate"}')
    socket.receive({ type: "Turn", transcript: "Last words.", end_of_turn: true })
    socket.receive({ type: "Termination" })
    await flushed
    socket.dispatch("close", { code: 1000 })

    expect(deltas).toEqual([{ text: "Last words.", isFinal: true }])
    expect(errors).toEqual([])
  })

  test("should finish soon after the last turn when the session is slow to terminate", async () => {
    const { session, socket, deltas } = await open()
    const startedAt = Date.now()
    const flushed = session.flush()

    socket.receive({ type: "Turn", transcript: "Already on its way.", end_of_turn: true })
    socket.receive({ type: "Turn", transcript: "Last words.", end_of_turn: true })
    await flushed

    expect(Date.now() - startedAt).toBeLessThan(VOICE_PROVIDER_FLUSH_WAIT_MS)
    expect(deltas.map((delta) => delta.text)).toEqual(["Already on its way.", "Last words."])
  })

  test("should wait for the last sentence when it is still being transcribed after an earlier one ends", async () => {
    const { session, socket, deltas } = await open()
    const flushed = session.flush()

    socket.receive({ type: "Turn", transcript: "First sentence.", end_of_turn: true })
    await Bun.sleep(100)
    socket.receive({ type: "Turn", transcript: "Second sen", end_of_turn: false })
    const settled = await Promise.race([flushed.then(() => true), Bun.sleep(400).then(() => false)])
    socket.receive({ type: "Turn", transcript: "Second sentence.", end_of_turn: true })
    await flushed

    expect({ settled, last: deltas.at(-1) }).toEqual({
      settled: false,
      last: { text: "Second sentence.", isFinal: true },
    })
  })

  test("should wait for a provider still working through buffered speech when the take is flushed", async () => {
    const { session, socket, deltas } = await open()
    jest.useFakeTimers()
    try {
      const threeSecondsOfAudio = Buffer.alloc(3 * 16_000 * 2)
      session.pushAudio(threeSecondsOfAudio)
      let flushed = false
      const flush = session.flush().then(() => (flushed = true))
      jest.advanceTimersByTime(VOICE_PROVIDER_FLUSH_WAIT_MS + 1_000)
      await Promise.resolve()
      expect(flushed).toBe(false)

      socket.receive({ type: "Turn", transcript: "Buffered speech.", end_of_turn: true })
      socket.receive({ type: "Termination" })
      await flush
      expect(deltas).toEqual([{ text: "Buffered speech.", isFinal: true }])
    } finally {
      jest.useRealTimers()
    }
  })

  test("should terminate the billed session when it is closed without a flush", async () => {
    const { session, socket } = await open()

    await session.close()

    expect(socket.sent).toEqual(['{"type":"Terminate"}'])
  })

  test("should report an error when the provider ends a session nobody stopped", async () => {
    const { socket, errors } = await open()

    socket.receive({ type: "Termination" })
    socket.dispatch("close", { code: 3008 })

    expect(errors).toEqual([{ code: "UPSTREAM_CLOSED", message: "AssemblyAI realtime closed (code 3008)" }])
  })
})
