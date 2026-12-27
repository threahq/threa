import { describe, expect, test } from "bun:test"
import { installFakeWebSocket, openFakeSession } from "./fake-web-socket.test-helper"
import { RealtimeSonioxStrategy } from "./realtime-soniox"

installFakeWebSocket()

const open = () =>
  openFakeSession(new RealtimeSonioxStrategy({ apiKey: "secret-key" }), { model: "stt-rt-v6", vocabulary: ["Threa"] })

const token = (text: string, is_final: boolean) => ({ text, is_final })

describe("RealtimeSonioxStrategy", () => {
  test("should send the configuration before any audio when a session opens", async () => {
    const { session, socket } = await open()
    session.pushAudio(Buffer.from([1, 2]))

    expect(JSON.parse(socket.sent[0] as string)).toEqual({
      model: "stt-rt-v6",
      audio_format: "pcm_s16le",
      sample_rate: 16_000,
      num_channels: 1,
      enable_endpoint_detection: true,
      max_endpoint_delay_ms: 2_000,
      context: { terms: ["Threa"] },
    })
    expect(socket.sent[1]).toEqual(new Uint8Array([1, 2]))
    expect(socket.options).toEqual({ headers: { Authorization: "Bearer secret-key" } })
  })

  test("should commit settled words at the endpoint when tokens settle across messages", async () => {
    const { socket, deltas } = await open()

    socket.receive({ tokens: [token("Hel", true), token("lo wor", false)] })
    socket.receive({ tokens: [token("lo world.", true), token("<end>", true), token(" Next", false)] })

    expect(deltas).toEqual([
      { text: "Hello wor", isFinal: false },
      { text: "Hello world.", isFinal: true },
      { text: "Next", isFinal: false },
    ])
  })

  test("should deliver the remaining words and end cleanly when the take is flushed", async () => {
    const { session, socket, deltas, errors } = await open()

    const flushed = session.flush()
    expect(socket.sent.at(-1)).toBe("")
    socket.receive({ tokens: [token("Last words", true)] })
    socket.receive({ tokens: [], finished: true })
    await flushed
    socket.dispatch("close", { code: 1000 })

    expect(deltas.at(-1)).toEqual({ text: "Last words", isFinal: true })
    expect(errors).toEqual([])
  })

  test("should clear the interim text when an unsettled word disappears", async () => {
    const { socket, deltas } = await open()

    socket.receive({ tokens: [token("uh", false)] })
    socket.receive({ tokens: [] })
    socket.receive({ tokens: [] })

    expect(deltas).toEqual([
      { text: "uh", isFinal: false },
      { text: "", isFinal: false },
    ])
  })

  test("should fail the take when the provider rejects the stream", async () => {
    const { socket, errors } = await open()

    socket.receive({ tokens: [], error_code: 401, error_type: "unauthenticated", error_message: "Invalid API key" })

    expect(errors).toEqual([{ code: "UPSTREAM_ERROR", message: "Soniox realtime error" }])
  })
})
