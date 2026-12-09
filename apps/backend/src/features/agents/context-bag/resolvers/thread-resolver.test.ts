import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from "bun:test"
import { ContextIntents, ContextRefKinds, Visibilities } from "@threahq/types"
import { ThreadResolver } from "./thread-resolver"
import { AttachmentRepository } from "../../../attachments"
import { MessageRepository } from "../../../messaging"
import { LinkPreviewRepository } from "../../../link-previews"
import { StreamRepository } from "../../../streams"
import { UserRepository } from "../../../workspaces"
import { PersonaRepository } from "../../persona-repository"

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
  afterEach(() => mock.restore())

  function seq(id: string, n: number): any {
    return makeMessage({ id, sequence: BigInt(n) })
  }

  it("centers a 50-message window around the focal message when the stream is large enough", async () => {
    spyOn(StreamRepository, "findById").mockResolvedValue(makeStream())
    spyOn(UserRepository, "findByIds").mockResolvedValue([{ id: "usr_author", name: "Author" }] as any)
    spyOn(PersonaRepository, "findByIds").mockResolvedValue([])
    spyOn(MessageRepository, "findThreadRoot").mockResolvedValue(null)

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
    expect(result.items).toHaveLength(50)
    expect(result.focalMessageId).toBe("msg_focal")
    const ids = result.items.map((i) => i.messageId)
    expect(ids).toContain("msg_focal")
    expect(ids[0]).toMatch(/^msg_b/)
    expect(ids[ids.length - 1]).toMatch(/^msg_a/)
  })

  it("rebalances toward the long side when the focal sits near the start of the stream", async () => {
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
    spyOn(StreamRepository, "findById").mockResolvedValue(makeStream())
    spyOn(UserRepository, "findByIds").mockResolvedValue([{ id: "usr_author", name: "Author" }] as any)
    spyOn(PersonaRepository, "findByIds").mockResolvedValue([])
    spyOn(MessageRepository, "findThreadRoot").mockResolvedValue(null)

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

    expect(list).toHaveBeenCalledWith(expect.anything(), "ws_1", "stream_source", { limit: 50 })
    expect(result.items.map((i) => i.messageId)).toEqual(["msg_recent_1", "msg_recent_2"])
    expect(result.focalMessageId).toBeNull()
  })
})
