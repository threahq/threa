import { describe, expect, test } from "bun:test"
import type { AuthorType } from "@threahq/types"
import { formatRetrievedContext, type EnrichedMessageResult } from "./context-formatter"

const WORKSPACE = "ws_1"

function message(overrides: Partial<EnrichedMessageResult> = {}): EnrichedMessageResult {
  return {
    id: "msg_1",
    streamId: "stream_1",
    content: "We decided to use Bun everywhere",
    authorId: "usr_1",
    authorType: "user" as AuthorType,
    authorName: "Kris",
    streamName: "General",
    streamType: "channel",
    createdAt: new Date("2026-07-01T10:00:00Z"),
    ...overrides,
  }
}

describe("formatRetrievedContext", () => {
  test("messages carry the input-only id tag AND a copyable deep link", () => {
    const text = formatRetrievedContext([], [message()], [], WORKSPACE)
    expect(text).toContain("[msg:msg_1 stream:stream_1 author:usr_1 type:user]")
    expect(text).toContain("Link: /w/ws_1/s/stream_1?m=msg_1")
  })

  test("messages group by conversation: the room first, a thread under its channel with its opening post on top", () => {
    const text = formatRetrievedContext(
      [],
      [
        message({
          id: "msg_reply",
          streamId: "stream_thread",
          streamName: "thread",
          content: "Signed off",
          thread: { channelName: "Launch", title: null, rootMessageId: "msg_root" },
        }),
        message({ id: "msg_other", streamId: "stream_other", streamName: "Random", content: "Unrelated" }),
        message({
          id: "msg_root",
          streamId: "stream_launch",
          streamName: "Launch",
          content: "Checklist",
          createdAt: new Date("2026-06-30T09:00:00Z"),
        }),
        message({
          id: "msg_room",
          streamId: "stream_room",
          streamName: "Ops",
          content: "Room note",
          inCurrentRoom: true,
        }),
      ],
      [],
      WORKSPACE
    )
    expect({
      headers: [...(text ?? "").matchAll(/^#### .+$/gm)].map((m) => m[0]),
      threadOrder: [...(text ?? "").matchAll(/^> (?:\[[^\]]+\] )?(.+)$/gm)]
        .map((m) => m[1])
        .filter((line) => line === "Checklist" || line === "Signed off" || line.includes("started the thread")),
    }).toEqual({
      headers: ["#### _Ops_ (the room this question was asked in)", "#### Thread in _Launch_", "#### _Random_"],
      threadOrder: [expect.stringContaining("started the thread"), "Checklist", "Signed off"],
    })
  })
})
