import { describe, expect, test } from "bun:test"
import { installFakeWebSocket, openFakeSession } from "./fake-web-socket.test-helper"
import { RealtimeElevenLabsStrategy } from "./realtime-elevenlabs"

installFakeWebSocket()

const openSession = (vocabulary?: string[]) =>
  openFakeSession(new RealtimeElevenLabsStrategy({ apiKey: "secret-key" }), { model: "scribe-v2-realtime", vocabulary })

describe("RealtimeElevenLabsStrategy connect", () => {
  test("connects with the model_id param and xi-api-key header", async () => {
    const { socket } = await openSession()
    expect(socket.url).toContain("model_id=scribe_v2_realtime")
    expect(socket.options).toMatchObject({ headers: { "xi-api-key": "secret-key" } })
  })

  test("should connect with commit_strategy=vad when a session opens", async () => {
    const { socket } = await openSession()
    expect(new URLSearchParams(socket.url.split("?")[1]).get("commit_strategy")).toBe("vad")
  })

  test("drops keyterms over the 20-char realtime limit instead of truncating them", async () => {
    const tooLong = "x".repeat(21)
    const { socket } = await openSession(["Threa", tooLong])
    expect(socket.params.getAll("keyterms")).toEqual(["Threa"])
  })

  test("caps keyterms at the 50-term realtime limit", async () => {
    const many = Array.from({ length: 60 }, (_, i) => `term${i}`)
    const { socket } = await openSession(many)
    expect(socket.params.getAll("keyterms")).toHaveLength(50)
  })
})

describe("RealtimeElevenLabsStrategy audio + transcripts", () => {
  test("should always commit enough audio for ElevenLabs to answer when a take is flushed", async () => {
    const { session, socket } = await openSession()
    const flushed = session.flush()

    const commits = socket.sent.map((sent) => JSON.parse(sent as string))
    expect(commits.map((commit) => commit.commit)).toEqual([true, true, true, true])
    const shortestCommitMs = 300
    for (const commit of commits) {
      const milliseconds = Buffer.from(commit.audio_base_64, "base64").length / 32
      expect(milliseconds).toBeGreaterThan(shortestCommitMs)
    }

    for (let i = 0; i < 3; i++) socket.receive({ message_type: "committed_transcript", text: "" })
    await flushed
  })

  test("should deliver every sentence of a buffered take and finish on the trailing empty commits", async () => {
    const { session, socket, deltas, errors } = await openSession()
    session.pushAudio(Buffer.alloc(30 * 16_000 * 2))
    let flushed = false
    const flush = session.flush().then(() => (flushed = true))

    socket.receive({ message_type: "committed_transcript", text: "First sentence." })
    for (let i = 0; i < 2; i++) socket.receive({ message_type: "committed_transcript", text: "" })
    socket.receive({ message_type: "committed_transcript", text: "Second sentence." })
    for (let i = 0; i < 2; i++) socket.receive({ message_type: "committed_transcript", text: "" })
    await Bun.sleep(0)
    expect(flushed).toBe(false)

    const startedAt = Date.now()
    socket.receive({ message_type: "committed_transcript", text: "" })
    await flush
    socket.dispatch("close", { code: 1000 })

    expect(Date.now() - startedAt).toBeLessThan(1_000)
    expect(deltas.map((delta) => delta.text)).toEqual(["First sentence.", "Second sentence."])
    expect(errors).toEqual([])
  })

  test("should finish the flush without an error when the provider refuses the commit and closes", async () => {
    const { session, socket, errors } = await openSession()
    const flushed = session.flush()
    socket.receive({ message_type: "commit_throttled", error: "Nothing to commit" })
    socket.dispatch("close", { code: 1000 })
    await flushed
    expect(errors).toEqual([])
  })

  test("partial_transcript emits an interim delta, committed_transcript a final one", async () => {
    const { socket, deltas } = await openSession()

    socket.receive({ message_type: "partial_transcript", text: "hel" })
    socket.receive({ message_type: "committed_transcript", text: "hello" })

    expect(deltas).toEqual([
      { text: "hel", isFinal: false },
      { text: "hello", isFinal: true },
    ])
  })

  test("an unsolicited close after open surfaces an UPSTREAM_CLOSED error", async () => {
    const { socket, errors } = await openSession()

    socket.dispatch("close", { code: 1006 })

    expect(errors).toEqual([{ code: "UPSTREAM_CLOSED", message: "ElevenLabs realtime closed (code 1006)" }])
  })
})
