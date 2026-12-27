import { describe, expect, test } from "bun:test"
import { FakeWebSocket, installFakeWebSocket, openFakeSession } from "./fake-web-socket.test-helper"
import { RealtimeDeepgramStrategy } from "./realtime-deepgram"

installFakeWebSocket()

const openSession = (vocabulary?: string[]) =>
  openFakeSession(new RealtimeDeepgramStrategy({ apiKey: "secret-key" }), { model: "nova-3", vocabulary })

describe("RealtimeDeepgramStrategy connect", () => {
  test("connects with the model and PCM16 params and a Token Authorization header", async () => {
    const { socket } = await openSession()
    expect(socket.url).toContain("model=nova-3")
    expect(socket.url).toContain("encoding=linear16")
    expect(socket.url).toContain("sample_rate=16000")
    expect(socket.url).toContain("channels=1")
    expect(socket.url).toContain("interim_results=true")
    expect(socket.options).toMatchObject({ headers: { Authorization: "Token secret-key" } })
  })

  test("should connect with language=multi and endpointing when no language is given", async () => {
    const { socket } = await openSession()
    const params = new URLSearchParams(socket.url.split("?")[1])
    expect({ language: params.get("language"), endpointing: params.get("endpointing") }).toEqual({
      language: "multi",
      endpointing: "300",
    })
  })

  test("appends a keyterm param per steering word (Nova-3 keyterm prompting)", async () => {
    const { socket } = await openSession(["Threa", "Ariadne", "  ", "Langfuse"])
    expect(socket.params.getAll("keyterm")).toEqual(["Threa", "Ariadne", "Langfuse"])
  })

  test("rejects if the socket closes before opening", async () => {
    const strategy = new RealtimeDeepgramStrategy({ apiKey: "k" })
    const p = strategy.open({ model: "nova-3" })
    await Promise.resolve()
    FakeWebSocket.last!.dispatch("close", { code: 1006 })
    await expect(p).rejects.toThrow(/closed before open/)
  })
})

describe("RealtimeDeepgramStrategy audio + transcripts", () => {
  test("flush ignores a prior final and resolves at the post-CloseStream Metadata boundary", async () => {
    const { session, socket, deltas } = await openSession()

    const flushed = session.flush()
    const msg = JSON.parse(socket.sent.at(-1) as string)
    expect(msg).toEqual({ type: "CloseStream" })

    let resolved = false
    void flushed.then(() => {
      resolved = true
    })
    socket.receive({
      type: "Results",
      is_final: true,
      channel: { alternatives: [{ transcript: "prior final" }] },
    })
    await Promise.resolve()
    expect(resolved).toBe(false)
    socket.receive({
      type: "Results",
      is_final: true,
      channel: { alternatives: [{ transcript: "last word" }] },
    })
    socket.receive({ type: "Metadata" })

    await flushed
    expect(deltas).toEqual([
      { text: "prior final", isFinal: true },
      { text: "last word", isFinal: true },
    ])
  })

  test("a server-initiated close after a successful flush does NOT surface an error", async () => {
    const { session, socket, errors } = await openSession()

    const flushed = session.flush()
    socket.receive({
      type: "Results",
      is_final: true,
      channel: { alternatives: [{ transcript: "ok" }] },
    })
    socket.receive({ type: "Metadata" })
    await flushed
    socket.dispatch("close", { code: 1000 })

    expect(errors).toEqual([])
  })

  test("Results with is_final=false emits an interim delta, is_final=true a final one", async () => {
    const { socket, deltas } = await openSession()

    socket.receive({
      type: "Results",
      is_final: false,
      channel: { alternatives: [{ transcript: "hel" }] },
    })
    socket.receive({
      type: "Results",
      is_final: true,
      channel: { alternatives: [{ transcript: "hello" }] },
    })

    expect(deltas).toEqual([
      { text: "hel", isFinal: false },
      { text: "hello", isFinal: true },
    ])
  })

  test("Results with empty transcript are ignored (keepalive frames)", async () => {
    const { socket, deltas } = await openSession()

    socket.receive({
      type: "Results",
      is_final: false,
      channel: { alternatives: [{ transcript: "" }] },
    })

    expect(deltas).toEqual([])
  })

  test("an unsolicited close after open surfaces an UPSTREAM_CLOSED error", async () => {
    const { socket, errors } = await openSession()

    socket.dispatch("close", { code: 1006 })

    expect(errors).toEqual([{ code: "UPSTREAM_CLOSED", message: "Deepgram realtime closed (code 1006)" }])
  })
})
