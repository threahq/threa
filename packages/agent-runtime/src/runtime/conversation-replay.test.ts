import { describe, expect, it } from "bun:test"
import type { ModelMessage } from "ai"
import {
  isNewSinceReplay,
  maskDeletedMessages,
  replayStored,
  summaryTurn,
  type ReplayConversation,
  type ReplaySession,
  type ReplaySource,
} from "./conversation-replay"

const visible = () => false

function recordingLog() {
  const warnings: { fields: Record<string, unknown>; message: string }[] = []
  return {
    warnings,
    log: { warn: (fields: Record<string, unknown>, message: string) => warnings.push({ fields, message }) },
  }
}

function session(
  id: string,
  lastSeen: bigint | null,
  messages: ModelMessage[] | null,
  extra: Partial<ReplaySession> = {}
) {
  return {
    id,
    lastSeenSequence: lastSeen,
    sentMessageIds: [],
    transcript: messages ? { messages, sourceStreamIds: [], audienceBrowses: false } : null,
    ...extra,
  } satisfies ReplaySession
}

function conversation(over: Partial<ReplayConversation>): ReplayConversation {
  return { compaction: null, compactedSessions: [], sessions: [], ...over }
}

const turnA: ModelMessage[] = [
  { role: "user", content: "[msg:msg_1 author:usr_1] read the page" },
  { role: "assistant", content: [{ type: "tool-call", toolCallId: "c1", toolName: "read_url", input: {} }] },
  {
    role: "tool",
    content: [{ type: "tool-result", toolCallId: "c1", toolName: "read_url", output: { type: "text", value: "x" } }],
  },
]
const turnB: ModelMessage[] = [{ role: "user", content: "[msg:msg_3 author:usr_1] and now?" }]

describe("replayStored", () => {
  it("should replay the compaction summary and then each transcript in order", () => {
    const { log } = recordingLog()
    const replay = replayStored(
      conversation({
        compaction: { summary: "Earlier we planned the trip.", sourceStreamIds: ["stream_a"], audienceBrowses: false },
        compactedSessions: [{ id: "sess_0", lastSeenSequence: 2n, sentMessageIds: ["msg_0"] }],
        sessions: [session("sess_1", 5n, turnA), session("sess_2", 9n, turnB, { sentMessageIds: ["msg_4"] })],
      }),
      { isHidden: visible, log }
    )

    expect(replay.messages).toEqual([summaryTurn("Earlier we planned the trip."), ...turnA, ...turnB])
    expect(replay.floor).toBe(9n)
    expect(replay.sentMessageIds).toEqual(new Set(["msg_0", "msg_4"]))
    expect(replay.sourceStreamIds).toEqual(["stream_a"])
  })

  it("should replay one placeholder when consecutive transcripts are hidden from this audience", () => {
    const { log, warnings } = recordingLog()
    const isHidden = (source: ReplaySource) => source.sourceStreamIds.includes("stream_secret")
    const secret = { messages: turnA, sourceStreamIds: ["stream_secret"], audienceBrowses: false }

    const replay = replayStored(
      conversation({
        sessions: [
          session("sess_1", 5n, null, { transcript: secret }),
          session("sess_2", 6n, null, { transcript: secret }),
          session("sess_3", 9n, turnB),
        ],
      }),
      { isHidden, log }
    )

    expect(replay.messages).toHaveLength(2)
    expect(replay.messages[0]!.content).toContain("hidden here")
    expect(replay.messages[1]).toEqual(turnB[0]!)
    expect(warnings.map((w) => w.fields.reason)).toEqual(["transcript_inaccessible", "transcript_inaccessible"])
  })

  it("should replay a placeholder and still advance the floor when a transcript is unreadable", () => {
    const { log, warnings } = recordingLog()

    const replay = replayStored(conversation({ sessions: [session("sess_1", 5n, null)] }), { isHidden: visible, log })

    expect(replay.messages[0]!.content).toContain("couldn't be restored")
    expect(replay.floor).toBe(5n)
    expect(warnings[0]!.fields).toEqual({ sessionId: "sess_1", reason: "transcript_unreadable" })
  })

  it("should warn about a gap when a transcript was written after a different floor", () => {
    const { log, warnings } = recordingLog()
    const later = { messages: turnB, sourceStreamIds: [], audienceBrowses: false, afterSequence: 3n }

    replayStored(
      conversation({ sessions: [session("sess_1", 5n, turnA), session("sess_2", 9n, null, { transcript: later })] }),
      {
        isHidden: visible,
        log,
      }
    )

    expect(warnings).toEqual([
      {
        fields: { sessionId: "sess_2", floor: "5" },
        message: "Replaying across a gap left by a turn that is no longer in the conversation",
      },
    ])
  })

  it("should not warn about a gap when transcripts do not record their floor", () => {
    const { log, warnings } = recordingLog()

    replayStored(conversation({ sessions: [session("sess_1", 5n, turnA), session("sess_2", 9n, turnB)] }), {
      isHidden: visible,
      log,
    })

    expect(warnings).toEqual([])
  })

  it("should start from floor zero when nothing has been replayed", () => {
    const { log } = recordingLog()
    expect(replayStored(conversation({}), { isHidden: visible, log }).floor).toBe(0n)
  })
})

describe("isNewSinceReplay", () => {
  const replay = { floor: 5n, sentMessageIds: new Set(["msg_sent"]) }

  it("should keep a message posted after the floor", () => {
    expect(isNewSinceReplay({ id: "msg_6", authorId: "usr_1", sequence: 6n }, replay, "persona_1")).toBe(true)
  })

  it("should drop a message at or below the floor", () => {
    expect(isNewSinceReplay({ id: "msg_5", authorId: "usr_1", sequence: 5n }, replay, "persona_1")).toBe(false)
  })

  it("should drop the persona's own message when a replayed turn already sent it", () => {
    expect(isNewSinceReplay({ id: "msg_sent", authorId: "persona_1", sequence: 7n }, replay, "persona_1")).toBe(false)
  })

  it("should keep another author's message even when its id matches a sent one", () => {
    expect(isNewSinceReplay({ id: "msg_sent", authorId: "usr_1", sequence: 7n }, replay, "persona_1")).toBe(true)
  })
})

describe("maskDeletedMessages", () => {
  it("should mask a deleted message whose content carries an attachment placeholder", () => {
    const withImage: ModelMessage = {
      role: "user",
      content: [
        { type: "text", text: "[msg:msg_img author:usr_1] what is in this picture" },
        { type: "text", text: "[image: photo.png]" },
      ],
    }

    expect(maskDeletedMessages([withImage, ...turnB], new Set(["msg_img"]))).toEqual([
      { role: "user", content: "[msg:msg_img author:usr_1] [Message deleted]" },
      ...turnB,
    ])
  })
})
