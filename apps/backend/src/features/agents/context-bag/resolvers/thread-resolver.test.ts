import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from "bun:test"
import { ContextIntents, ContextRefKinds, Visibilities } from "@threahq/types"
import { ThreadResolver } from "./thread-resolver"
import { AttachmentRepository } from "../../../attachments"
import { MessageRepository } from "../../../messaging"
import { LinkPreviewRepository } from "../../../link-previews"
import { StreamRepository } from "../../../streams"
import { UserRepository } from "../../../workspaces"
import { PersonaRepository } from "../../persona-repository"

// Default to an empty map so individual tests don't have to re-stub it;
// tests that care about attachment rendering override locally.
beforeEach(() => {
  spyOn(AttachmentRepository, "findByMessageIds").mockResolvedValue(new Map())
  spyOn(LinkPreviewRepository, "findByMessageIds").mockResolvedValue(new Map())
})

function makeStream(overrides: Record<string, any> = {}): any {
  return {
    id: "stream_source",
    workspaceId: "ws_1",
    type: "channel",
    visibility: Visibilities.PRIVATE,
    companionMode: "off",
    companionPersonaId: null,
    createdBy: "usr_1",
    createdAt: new Date(),
    updatedAt: new Date(),
    archivedAt: null,
    displayName: null,
    slug: null,
    description: null,
    parentStreamId: null,
    parentAnchorId: null,
    rootStreamId: null,
    ...overrides,
  }
}

function makeMessage(overrides: Record<string, any> = {}): any {
  return {
    id: "msg_a",
    streamId: "stream_source",
    sequence: 1n,
    authorId: "usr_author",
    authorType: "user",
    contentMarkdown: "hello",
    contentJson: { type: "doc", content: [] },
    replyCount: 0,
    clientMessageId: null,
    sentVia: null,
    reactions: {},
    metadata: {},
    editedAt: null,
    deletedAt: null,
    createdAt: new Date("2026-04-22T09:00:00Z"),
    ...overrides,
  }
}

function dbReading(...readableStreamIds: string[]): any {
  return {
    query: async ({ text }: { text: string }) => {
      if (!text.includes("s.id = ANY(")) throw new Error(`Unstubbed query: ${text}`)
      return { rows: readableStreamIds.map((id) => ({ id })) }
    },
  }
}

describe("ThreadResolver.assertAccess", () => {
  afterEach(() => mock.restore())

  it("allows a stream the access predicate reads", async () => {
    const stream = makeStream()
    spyOn(StreamRepository, "findById").mockResolvedValue(stream)

    await ThreadResolver.assertAccess(
      dbReading(stream.id),
      { kind: ContextRefKinds.THREAD, streamId: stream.id },
      "usr_x",
      stream.workspaceId
    )
  })

  it("rejects a stream the access predicate does not read", async () => {
    spyOn(StreamRepository, "findById").mockResolvedValue(makeStream())

    await expect(
      ThreadResolver.assertAccess(
        dbReading(),
        { kind: ContextRefKinds.THREAD, streamId: "stream_source" },
        "usr_x",
        "ws_1"
      )
    ).rejects.toThrow(/No access/)
  })
})

describe("ThreadResolver.fetch", () => {
  afterEach(() => mock.restore())

  it("produces a fingerprint that changes when contentMarkdown changes", async () => {
    const findStream = spyOn(StreamRepository, "findById").mockResolvedValue(makeStream())
    spyOn(UserRepository, "findByIds").mockResolvedValue([{ id: "usr_author", name: "Author" }] as any)
    spyOn(PersonaRepository, "findByIds").mockResolvedValue([])

    const listMock = spyOn(MessageRepository, "list")
    listMock.mockResolvedValueOnce([makeMessage({ contentMarkdown: "v1" })])
    const first = await ThreadResolver.fetch({} as any, "ws_1", {
      kind: ContextRefKinds.THREAD,
      streamId: "stream_source",
    })

    listMock.mockResolvedValueOnce([makeMessage({ contentMarkdown: "v2" })])
    const second = await ThreadResolver.fetch({} as any, "ws_1", {
      kind: ContextRefKinds.THREAD,
      streamId: "stream_source",
    })

    expect(findStream).toHaveBeenCalledWith(expect.anything(), "ws_1", "stream_source")
    expect(first.fingerprint).not.toBe(second.fingerprint)
    expect(first.inputs[0].contentFingerprint).not.toBe(second.inputs[0].contentFingerprint)
  })

  it("throws CONTEXT_ANCHOR_OUT_OF_WINDOW when the anchor exists but predates the fetch window", async () => {
    // The anchor is a real message in the same stream — it just isn't in the
    // most-recent MAX_FETCH slice. Caller should get a different code so the
    // frontend can render an actionable error (e.g. "widen context").
    spyOn(StreamRepository, "findById").mockResolvedValue(makeStream())
    spyOn(UserRepository, "findByIds").mockResolvedValue([])
    spyOn(PersonaRepository, "findByIds").mockResolvedValue([])
    spyOn(MessageRepository, "list").mockResolvedValue([makeMessage({ id: "msg_recent" })])
    spyOn(MessageRepository, "findById").mockResolvedValue(makeMessage({ id: "msg_old", streamId: "stream_source" }))

    await expect(
      ThreadResolver.fetch({} as any, "ws_1", {
        kind: ContextRefKinds.THREAD,
        streamId: "stream_source",
        fromMessageId: "msg_old",
      })
    ).rejects.toMatchObject({ code: "CONTEXT_ANCHOR_OUT_OF_WINDOW" })
  })

  it("prepends the parent (root) message when the source is a thread", async () => {
    // Regression: threads without the root message are unintelligible.
    // Contract: we route through `MessageRepository.findThreadRoot`, so the
    // test spies on that directly rather than `findById` (the implementation
    // detail findThreadRoot calls internally).
    const thread = makeStream({
      id: "stream_thread",
      type: "thread",
      parentStreamId: "stream_root",
      parentAnchorId: "msg_root",
    })
    spyOn(StreamRepository, "findById").mockResolvedValue(thread)
    spyOn(UserRepository, "findByIds").mockResolvedValue([{ id: "usr_author", name: "Author" }] as any)
    spyOn(PersonaRepository, "findByIds").mockResolvedValue([])
    spyOn(MessageRepository, "list").mockResolvedValue([
      makeMessage({ id: "msg_reply_1", streamId: "stream_thread" }),
      makeMessage({ id: "msg_reply_2", streamId: "stream_thread" }),
    ])
    spyOn(MessageRepository, "findThreadRoot").mockResolvedValue(
      makeMessage({
        id: "msg_root",
        streamId: "stream_root",
        contentMarkdown: "the originating message",
      })
    )

    const result = await ThreadResolver.fetch({} as any, "ws_1", {
      kind: ContextRefKinds.THREAD,
      streamId: "stream_thread",
    })

    expect(result.items.map((i) => i.messageId)).toEqual(["msg_root", "msg_reply_1", "msg_reply_2"])
    expect(result.items[0].contentMarkdown).toBe("the originating message")
  })
})

describe("ThreadResolver.fetch — DISCUSS_THREAD windowing", () => {
  // The discuss-thread intent narrows the source stream to ~50 messages
  // around an anchor instead of dumping the full tail. These tests pin the
  // shape of that window — failure mode this guards against is "Ariadne
  // gets the entire stream and can't tell what the user actually wants to
  // discuss", which is what motivated the change.
  afterEach(() => mock.restore())

  function seq(id: string, n: number): any {
    return makeMessage({ id, sequence: BigInt(n) })
  }

  it("centers a 50-message window around the focal message when the stream is large enough", async () => {
    spyOn(StreamRepository, "findById").mockResolvedValue(makeStream())
    spyOn(UserRepository, "findByIds").mockResolvedValue([{ id: "usr_author", name: "Author" }] as any)
    spyOn(PersonaRepository, "findByIds").mockResolvedValue([])
    spyOn(MessageRepository, "findThreadRoot").mockResolvedValue(null)

    // Simulate `findSurrounding` returning 50 before + focal + 50 after.
    const before = Array.from({ length: 50 }, (_, i) => seq(`msg_b${i}`, i + 1))
    const focal = seq("msg_focal", 51)
    const after = Array.from({ length: 50 }, (_, i) => seq(`msg_a${i}`, i + 52))
    const surrounding = [...before, focal, ...after]
    const findSurrounding = spyOn(MessageRepository, "findSurrounding").mockResolvedValue(surrounding)

    const result = await ThreadResolver.fetch(
      {} as any,
      "ws_1",
      { kind: ContextRefKinds.THREAD, streamId: "stream_source", originMessageId: "msg_focal" },
      { intent: ContextIntents.DISCUSS_THREAD }
    )

    expect(findSurrounding).toHaveBeenCalledWith(expect.anything(), "ws_1", "msg_focal", "stream_source", 50, 50)
    // 50-total window: 24 before + focal + 25 after (or 25/24, depending on
    // halving — what matters is total === 50 and focal is included).
    expect(result.items).toHaveLength(50)
    expect(result.focalMessageId).toBe("msg_focal")
    const ids = result.items.map((i) => i.messageId)
    expect(ids).toContain("msg_focal")
    expect(ids[0]).toMatch(/^msg_b/)
    expect(ids[ids.length - 1]).toMatch(/^msg_a/)
  })

  it("rebalances toward the long side when the focal sits near the start of the stream", async () => {
    // Focal at index 5: only 5 messages before it, plenty after. We should
    // see all 5 before + focal + 44 after, not 5 before + focal + 24 after.
    spyOn(StreamRepository, "findById").mockResolvedValue(makeStream())
    spyOn(UserRepository, "findByIds").mockResolvedValue([{ id: "usr_author", name: "Author" }] as any)
    spyOn(PersonaRepository, "findByIds").mockResolvedValue([])
    spyOn(MessageRepository, "findThreadRoot").mockResolvedValue(null)

    const before = Array.from({ length: 5 }, (_, i) => seq(`msg_b${i}`, i + 1))
    const focal = seq("msg_focal", 6)
    const after = Array.from({ length: 50 }, (_, i) => seq(`msg_a${i}`, i + 7))
    spyOn(MessageRepository, "findSurrounding").mockResolvedValue([...before, focal, ...after])

    const result = await ThreadResolver.fetch(
      {} as any,
      "ws_1",
      { kind: ContextRefKinds.THREAD, streamId: "stream_source", originMessageId: "msg_focal" },
      { intent: ContextIntents.DISCUSS_THREAD }
    )

    expect(result.items).toHaveLength(50)
    const ids = result.items.map((i) => i.messageId)
    expect(ids.filter((id) => id.startsWith("msg_b"))).toHaveLength(5)
    expect(ids.filter((id) => id.startsWith("msg_a"))).toHaveLength(44)
    expect(ids).toContain("msg_focal")
  })

  it("falls back to the stream tail (not a deletion-skewed slice) when the focal message is soft-deleted", async () => {
    // Regression: `MessageRepository.findSurrounding` looks the target's
    // sequence up without a `deleted_at` filter but excludes the target
    // itself from its neighbor query. So a soft-deleted focal produces
    // `surrounding.length > 0, targetIdx < 0`. Slicing the surrounding
    // result here would give a window skewed around the deletion point;
    // the user's anchor is unrecoverable so we return the recent-tail
    // (slash-command shape) instead.
    spyOn(StreamRepository, "findById").mockResolvedValue(makeStream())
    spyOn(UserRepository, "findByIds").mockResolvedValue([{ id: "usr_author", name: "Author" }] as any)
    spyOn(PersonaRepository, "findByIds").mockResolvedValue([])
    spyOn(MessageRepository, "findThreadRoot").mockResolvedValue(null)

    // Surrounding query found the deleted target's neighbors (so the array
    // is non-empty) but the target row itself was filtered out by the
    // `deleted_at IS NULL` clause on the neighbor query.
    const neighborsAroundDeletion = [seq("msg_neighbor_a", 100), seq("msg_neighbor_b", 102)]
    spyOn(MessageRepository, "findSurrounding").mockResolvedValue(neighborsAroundDeletion)
    const list = spyOn(MessageRepository, "list").mockResolvedValue([
      seq("msg_recent_1", 500),
      seq("msg_recent_2", 501),
    ])

    const result = await ThreadResolver.fetch(
      {} as any,
      "ws_1",
      { kind: ContextRefKinds.THREAD, streamId: "stream_source", originMessageId: "msg_deleted" },
      { intent: ContextIntents.DISCUSS_THREAD }
    )

    // Recent tail, not the deletion-skewed window.
    expect(list).toHaveBeenCalledWith(expect.anything(), "ws_1", "stream_source", { limit: 50 })
    expect(result.items.map((i) => i.messageId)).toEqual(["msg_recent_1", "msg_recent_2"])
    expect(result.focalMessageId).toBeNull()
  })
})
