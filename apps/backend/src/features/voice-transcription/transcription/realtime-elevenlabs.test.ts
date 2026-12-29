import { describe, expect, test } from "bun:test"
import { installFakeWebSocket, openFakeSession } from "./fake-web-socket.test-helper"
import { RealtimeElevenLabsStrategy } from "./realtime-elevenlabs"

installFakeWebSocket()

const openSession = (vocabulary?: string[]) =>
  openFakeSession(new RealtimeElevenLabsStrategy({ apiKey: "secret-key" }), { model: "scribe-v2-realtime", vocabulary })

const EMPTY_COMMIT = { message_type: "committed_transcript", text: "" }

const word = (text: string, start: number, duration = 0.2) => ({ text, start, end: start + duration, type: "word" })
const space = (start: number) => ({ text: " ", start, end: start + 0.1, type: "spacing" })

const commitSentTwice = (text: string, words: object[] | null = null) => [
  { message_type: "committed_transcript", text },
  { message_type: "committed_transcript_with_timestamps", text, words },
]

const oneSecond = () => Buffer.alloc(16_000 * 2)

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

  test("should ask for word timestamps when a session opens", async () => {
    const { socket } = await openSession()
    expect(socket.params.get("include_timestamps")).toBe("true")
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

    for (const message of commitSentTwice("First sentence.")) socket.receive(message)
    for (let i = 0; i < 2; i++) socket.receive({ message_type: "committed_transcript", text: "" })
    for (const message of commitSentTwice("Second sentence.")) socket.receive(message)
    for (let i = 0; i < 2; i++) socket.receive({ message_type: "committed_transcript", text: "" })
    await Bun.sleep(0)
    expect(flushed).toBe(false)

    const startedAt = Date.now()
    socket.receive({ message_type: "committed_transcript", text: "" })
    await flush
    socket.dispatch("close", { code: 1000 })

    expect(Date.now() - startedAt).toBeLessThan(1_000)
    expect(deltas.filter((delta) => delta.isFinal).map((delta) => delta.text)).toEqual([
      "First sentence.",
      "Second sentence.",
    ])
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

  test.each([[null], [[word("hello", 0.1), space(0.4), word("you", 0.5)]]])(
    "should make committed text final once, on the message with timestamps (words: %j)",
    async (words) => {
      const { session, socket, deltas } = await openSession()
      session.pushAudio(oneSecond())

      socket.receive({ message_type: "partial_transcript", text: "hel" })
      for (const message of commitSentTwice("hello you", words)) socket.receive(message)

      expect(deltas).toEqual([
        { text: "hel", isFinal: false },
        { text: "hello you", isFinal: false },
        { text: "hello you", isFinal: true },
      ])
    }
  )

  test("should keep a word that the end of the audio cuts off", async () => {
    const { session, socket, deltas } = await openSession()
    session.pushAudio(oneSecond())

    for (const message of commitSentTwice("ten", [word("ten", 0.8, 0.26)])) socket.receive(message)

    expect(deltas.at(-1)).toEqual({ text: "ten", isFinal: true })
  })

  test("should drop a made-up word that starts after the audio when it shares a commit with real words", async () => {
    const { session, socket, deltas } = await openSession()
    session.pushAudio(oneSecond())

    const words = [word("bra", 0.2), space(0.4), word("ju.", 0.7), space(0.9), word("Där.", 1.3)]
    for (const message of commitSentTwice("bra ju. Där.", words)) socket.receive(message)

    expect(deltas).toEqual([
      { text: "bra ju. Där.", isFinal: false },
      { text: "bra ju.", isFinal: true },
    ])
  })

  test.each([
    ["starts after the audio", [word("Där.", 1.3)]],
    ["is mostly after the audio", [word("Där.", 0.95, 0.4)]],
    ["is too short to have been said", [word("Där.", 0.8, 0.02)]],
    ["has no timing", []],
  ])("should count a commit as empty when its only word %s", async (_, words) => {
    const { session, socket, deltas } = await openSession()
    session.pushAudio(oneSecond())
    let flushed = false
    const flush = session.flush().then(() => (flushed = true))

    for (const message of [EMPTY_COMMIT, ...commitSentTwice("Där.", words)]) socket.receive(message)
    await Bun.sleep(0)
    expect(flushed).toBe(false)
    expect(deltas).toEqual([
      { text: "Där.", isFinal: false },
      { text: "", isFinal: false },
    ])

    socket.receive(EMPTY_COMMIT)
    await flush
    expect(deltas.filter((delta) => delta.isFinal)).toEqual([])
  })

  test("should clear a made-up interim and finish on the third empty commit", async () => {
    const { session, socket, deltas } = await openSession()
    session.pushAudio(oneSecond())
    const flush = session.flush()

    const ending = [EMPTY_COMMIT, EMPTY_COMMIT, { message_type: "partial_transcript", text: "Ja." }, EMPTY_COMMIT]
    for (const message of [...commitSentTwice("hello", [word("hello", 0.1)]), ...ending]) socket.receive(message)
    await flush

    expect(deltas).toEqual([
      { text: "hello", isFinal: false },
      { text: "hello", isFinal: true },
      { text: "Ja.", isFinal: false },
      { text: "", isFinal: false },
    ])
  })

  test("should keep an uncommitted interim when the provider refuses the commit", async () => {
    const { session, socket, deltas } = await openSession()
    session.pushAudio(oneSecond())
    const flush = session.flush()

    socket.receive({ message_type: "partial_transcript", text: "hello" })
    socket.receive({ message_type: "commit_throttled", error: "Nothing to commit" })
    await flush

    expect(deltas).toEqual([{ text: "hello", isFinal: false }])
  })

  test("should not count empty commits from before the last audio when a take is flushed", async () => {
    const { session, socket, deltas } = await openSession()
    session.pushAudio(oneSecond())
    for (let i = 0; i < 2; i++) socket.receive(EMPTY_COMMIT)
    session.pushAudio(oneSecond())
    socket.receive({ message_type: "partial_transcript", text: "hello" })
    let flushed = false
    const flush = session.flush().then(() => (flushed = true))

    socket.receive(EMPTY_COMMIT)
    await Bun.sleep(0)
    expect(flushed).toBe(false)

    for (const message of commitSentTwice("hello", [word("hello", 1.1)])) socket.receive(message)
    for (let i = 0; i < 3; i++) socket.receive(EMPTY_COMMIT)
    await flush
    expect(deltas.filter((delta) => delta.isFinal)).toEqual([{ text: "hello", isFinal: true }])
  })

  test("an unsolicited close after open surfaces an UPSTREAM_CLOSED error", async () => {
    const { socket, errors } = await openSession()

    socket.dispatch("close", { code: 1006 })

    expect(errors).toEqual([{ code: "UPSTREAM_CLOSED", message: "ElevenLabs realtime closed (code 1006)" }])
  })
})
