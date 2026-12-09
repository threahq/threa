import { describe, test, expect, mock, beforeEach, afterEach, spyOn } from "bun:test"
import type { JSONContent } from "@threahq/types"
import type { Querier } from "../../db"
import { MessageRepository, type Message } from "../messaging"
import { UserRepository } from "../workspaces"
import { PersonaRepository } from "./persona-repository"
import { messageVersionKey } from "../messaging"
import { resolveQuoteReplies, renderMessageWithQuoteContext, extractAppendedQuoteContext } from "./quote-resolver"

const mockClient = {} as Querier

function paragraph(text: string): JSONContent {
  return { type: "paragraph", content: [{ type: "text", text }] }
}

function quoteReplyNode(messageId: string, streamId = "stream_src"): JSONContent {
  return {
    type: "quoteReply",
    attrs: {
      messageId,
      streamId,
      authorName: "Quoted Author",
      authorId: "usr_quoted",
      actorType: "user",
      snippet: `snippet for ${messageId}`,
    },
  }
}

function pinnedQuoteReplyNode(messageId: string, version: number, streamId = "stream_src"): JSONContent {
  const node = quoteReplyNode(messageId, streamId)
  return { ...node, attrs: { ...node.attrs, version } }
}

function doc(...nodes: JSONContent[]): JSONContent {
  return { type: "doc", content: nodes }
}

function createMessage(overrides: Partial<Message> & { id: string }): Message {
  const base: Message = {
    id: overrides.id,
    streamId: "stream_main",
    sequence: 1n,
    authorId: "usr_alice",
    authorType: "user",
    contentJson: doc(paragraph(`body of ${overrides.id}`)),
    contentMarkdown: `body of ${overrides.id}`,
    replyCount: 0,
    reactions: {},
    metadata: {},
    conversationIntent: null,
    revision: 1,
    clientMessageId: null,
    sentVia: null,
    editedAt: null,
    deletedAt: null,
    createdAt: new Date("2024-01-01T10:00:00Z"),
    ciphertext: null,
    envelope: null,
    e2eVersion: null,
  }
  return { ...base, ...overrides }
}

const mockFindByIdsInStreams = mock((_db: Querier, _workspaceId: string, _ids: string[], _streamIds: string[]) =>
  Promise.resolve(new Map<string, Message>())
)
const mockFindUsersByIds = mock(() => Promise.resolve([] as { id: string; name: string }[]))
const mockFindPersonasByIds = mock(() => Promise.resolve([] as { id: string; name: string }[]))

function primeUsers(byId: Record<string, string>): void {
  mockFindUsersByIds.mockResolvedValue(Object.entries(byId).map(([id, name]) => ({ id, name })))
}

describe("resolveQuoteReplies", () => {
  beforeEach(() => {
    mockFindByIdsInStreams.mockReset()
    mockFindUsersByIds.mockReset()
    mockFindPersonasByIds.mockReset()
    mockFindUsersByIds.mockResolvedValue([])
    mockFindPersonasByIds.mockResolvedValue([])
    spyOn(MessageRepository, "findByIdsInStreams").mockImplementation(mockFindByIdsInStreams as never)
    spyOn(UserRepository, "findByIds").mockImplementation(mockFindUsersByIds as never)
    spyOn(PersonaRepository, "findByIds").mockImplementation(mockFindPersonasByIds as never)
  })

  afterEach(() => mock.restore())

  test("resolves a single direct precursor", async () => {
    const seed = createMessage({
      id: "msg_A",
      contentJson: doc(quoteReplyNode("msg_B"), paragraph("reply text")),
    })
    const precursor = createMessage({ id: "msg_B", contentMarkdown: "original" })
    mockFindByIdsInStreams.mockResolvedValueOnce(new Map([["msg_B", precursor]]))
    primeUsers({ usr_alice: "Alice" })

    const { resolved } = await resolveQuoteReplies(mockClient, "ws_test", {
      seedMessages: [seed],
      accessibleStreamIds: new Set(["stream_main"]),
    })

    expect(resolved.size).toBe(1)
    expect(resolved.get("msg_B")?.id).toBe("msg_B")
    expect(mockFindByIdsInStreams).toHaveBeenCalledTimes(1)
    expect(mockFindByIdsInStreams.mock.calls[0].slice(1, 3)).toEqual(["ws_test", ["msg_B"]])
  })

  test("follows a depth chain up to maxDepth=5", async () => {
    const seed = createMessage({ id: "msg_A", contentJson: doc(quoteReplyNode("msg_B")) })
    const b = createMessage({ id: "msg_B", contentJson: doc(quoteReplyNode("msg_C")) })
    const c = createMessage({ id: "msg_C", contentJson: doc(quoteReplyNode("msg_D")) })
    const d = createMessage({ id: "msg_D", contentJson: doc(quoteReplyNode("msg_E")) })
    const e = createMessage({ id: "msg_E", contentJson: doc(quoteReplyNode("msg_F")) })
    const f = createMessage({ id: "msg_F", contentJson: doc(quoteReplyNode("msg_G")) })

    mockFindByIdsInStreams
      .mockResolvedValueOnce(new Map([["msg_B", b]]))
      .mockResolvedValueOnce(new Map([["msg_C", c]]))
      .mockResolvedValueOnce(new Map([["msg_D", d]]))
      .mockResolvedValueOnce(new Map([["msg_E", e]]))
      .mockResolvedValueOnce(new Map([["msg_F", f]]))
    primeUsers({ usr_alice: "Alice" })

    const { resolved } = await resolveQuoteReplies(mockClient, "ws_test", {
      seedMessages: [seed],
      accessibleStreamIds: new Set(["stream_main"]),
      maxDepth: 5,
    })

    expect([...resolved.keys()].sort()).toEqual(["msg_B", "msg_C", "msg_D", "msg_E", "msg_F"])
    expect(mockFindByIdsInStreams).toHaveBeenCalledTimes(5)
  })

  test("cycle detection: A → B → A terminates", async () => {
    const seed = createMessage({ id: "msg_A", contentJson: doc(quoteReplyNode("msg_B")) })
    const b = createMessage({ id: "msg_B", contentJson: doc(quoteReplyNode("msg_A")) })
    mockFindByIdsInStreams.mockResolvedValueOnce(new Map([["msg_B", b]]))

    const { resolved } = await resolveQuoteReplies(mockClient, "ws_test", {
      seedMessages: [seed],
      accessibleStreamIds: new Set(["stream_main"]),
    })

    expect([...resolved.keys()]).toEqual(["msg_B"])
    expect(mockFindByIdsInStreams).toHaveBeenCalledTimes(1)
  })

  test("passes accessibleStreamIds to the SQL-level filter", async () => {
    const seed = createMessage({ id: "msg_A", contentJson: doc(quoteReplyNode("msg_B")) })
    mockFindByIdsInStreams.mockResolvedValueOnce(new Map())

    await resolveQuoteReplies(mockClient, "ws_test", {
      seedMessages: [seed],
      accessibleStreamIds: new Set(["stream_main", "stream_other"]),
    })

    const streamIdsArg = mockFindByIdsInStreams.mock.calls[0][3]
    expect(new Set(streamIdsArg)).toEqual(new Set(["stream_main", "stream_other"]))
  })

  test("maxTotalResolved caps total precursors fetched", async () => {
    const manyQuotes = Array.from({ length: 10 }, (_, i) => quoteReplyNode(`msg_B${i}`))
    const seed = createMessage({ id: "msg_A", contentJson: doc(...manyQuotes) })
    mockFindByIdsInStreams.mockImplementation((_db, _workspaceId, ids) => {
      const result = new Map<string, Message>()
      for (const id of ids) {
        result.set(id, createMessage({ id, contentMarkdown: `body ${id}` }))
      }
      return Promise.resolve(result)
    })

    const { resolved } = await resolveQuoteReplies(mockClient, "ws_test", {
      seedMessages: [seed],
      accessibleStreamIds: new Set(["stream_main"]),
      maxTotalResolved: 3,
    })

    expect(resolved.size).toBe(3)
    expect(mockFindByIdsInStreams.mock.calls[0][2]).toEqual(["msg_B0", "msg_B1", "msg_B2"])
  })
})

describe("renderMessageWithQuoteContext", () => {
  test("appends a quoted-source block for a resolved precursor", () => {
    const seed = createMessage({
      id: "msg_A",
      contentJson: doc(quoteReplyNode("msg_B"), paragraph("my reply")),
      contentMarkdown:
        "> snippet for msg_B\n>\n> — [Quoted Author](quote:stream_src/msg_B/usr_quoted/user)\n\nmy reply",
    })
    const b = createMessage({
      id: "msg_B",
      streamId: "stream_src",
      authorId: "usr_bob",
      contentMarkdown: "The full original body of msg_B",
      createdAt: new Date("2024-01-01T09:00:00Z"),
    })
    const rendered = renderMessageWithQuoteContext(seed, new Map([["msg_B", b]]), new Map([["usr_bob", "Bob"]]))

    expect(rendered).toContain(seed.contentMarkdown)
    expect(rendered).toContain(
      '<quoted-source id="msg_B" author="Bob" streamId="stream_src" createdAt="2024-01-01T09:00:00.000Z">'
    )
    expect(rendered).toContain("The full original body of msg_B")
    expect(rendered).toContain("</quoted-source>")
  })

  test("nests quoted-source blocks for chained precursors", () => {
    const a = createMessage({ id: "msg_A", contentJson: doc(quoteReplyNode("msg_B")), contentMarkdown: "A body" })
    const b = createMessage({
      id: "msg_B",
      contentJson: doc(quoteReplyNode("msg_C")),
      contentMarkdown: "B body",
      authorId: "usr_bob",
    })
    const c = createMessage({ id: "msg_C", contentMarkdown: "C body", authorId: "usr_carol" })

    const rendered = renderMessageWithQuoteContext(
      a,
      new Map([
        ["msg_B", b],
        ["msg_C", c],
      ]),
      new Map([
        ["usr_bob", "Bob"],
        ["usr_carol", "Carol"],
      ])
    )

    const bIdx = rendered.indexOf('id="msg_B"')
    const cIdx = rendered.indexOf('id="msg_C"')
    expect(bIdx).toBeGreaterThan(-1)
    expect(cIdx).toBeGreaterThan(-1)
    expect(cIdx).toBeGreaterThan(bIdx)
    expect(rendered).toContain("C body")
  })

  test("stops expanding at maxDepth", () => {
    const a = createMessage({ id: "msg_A", contentJson: doc(quoteReplyNode("msg_B")), contentMarkdown: "A" })
    const b = createMessage({ id: "msg_B", contentJson: doc(quoteReplyNode("msg_C")), contentMarkdown: "B" })
    const c = createMessage({ id: "msg_C", contentMarkdown: "C" })

    const rendered = renderMessageWithQuoteContext(
      a,
      new Map([
        ["msg_B", b],
        ["msg_C", c],
      ]),
      new Map(),
      0,
      1
    )

    expect(rendered).toContain('id="msg_B"')
    expect(rendered).not.toContain('id="msg_C"')
  })
})

describe("pinned quote precursors", () => {
  beforeEach(() => {
    mockFindByIdsInStreams.mockReset()
    mockFindUsersByIds.mockReset()
    mockFindPersonasByIds.mockReset()
    mockFindUsersByIds.mockResolvedValue([])
    mockFindPersonasByIds.mockResolvedValue([])
    spyOn(MessageRepository, "findByIdsInStreams").mockImplementation(mockFindByIdsInStreams as never)
    spyOn(UserRepository, "findByIds").mockImplementation(mockFindUsersByIds as never)
    spyOn(PersonaRepository, "findByIds").mockImplementation(mockFindPersonasByIds as never)
  })

  afterEach(() => mock.restore())

  test("renders the pinned revision's body and tags the block with its version", () => {
    const seed = createMessage({ id: "msg_A", contentJson: doc(pinnedQuoteReplyNode("msg_B", 1)) })
    const b = createMessage({
      id: "msg_B",
      streamId: "stream_src",
      authorId: "usr_bob",
      revision: 3,
      contentMarkdown: "body as it reads now",
      createdAt: new Date("2024-01-01T09:00:00Z"),
    })

    const rendered = renderMessageWithQuoteContext(
      seed,
      new Map([["msg_B", b]]),
      new Map([["usr_bob", "Bob"]]),
      0,
      5,
      new Map([
        [
          messageVersionKey("msg_B", 1),
          {
            id: "msgver_1",
            messageId: "msg_B",
            versionNumber: 1,
            contentJson: doc(paragraph("body when quoted")),
            contentMarkdown: "body when quoted",
            editedBy: "usr_bob",
            createdAt: new Date("2024-01-01T10:00:00.000Z"),
          },
        ],
      ])
    )

    expect(rendered).toBe(
      [
        seed.contentMarkdown,
        "",
        '<quoted-source id="msg_B" author="Bob" streamId="stream_src" createdAt="2024-01-01T09:00:00.000Z" version="1">',
        "body when quoted",
        "</quoted-source>",
      ].join("\n")
    )
  })
})

describe("renderMessageWithQuoteContext rendered streams", () => {
  test("should collect only the streams of quotes the pinned versions actually render", () => {
    const seed = createMessage({ id: "msg_seed", contentJson: doc(pinnedQuoteReplyNode("msg_A", 1, "stream_a")) })
    const a = createMessage({
      id: "msg_A",
      streamId: "stream_a",
      revision: 2,
      contentJson: doc(quoteReplyNode("msg_B", "stream_b")),
    })
    const b = createMessage({ id: "msg_B", streamId: "stream_b" })
    const renderedStreamIds = new Set<string>()

    renderMessageWithQuoteContext(
      seed,
      new Map([
        ["msg_A", a],
        ["msg_B", b],
      ]),
      new Map(),
      0,
      5,
      new Map([
        [
          messageVersionKey("msg_A", 1),
          {
            id: "msgver_1",
            messageId: "msg_A",
            versionNumber: 1,
            contentJson: doc(paragraph("before the edit")),
            contentMarkdown: "before the edit",
            editedBy: "usr_1",
            createdAt: new Date("2024-01-01T10:00:00.000Z"),
          },
        ],
      ]),
      renderedStreamIds
    )

    expect([...renderedStreamIds]).toEqual(["stream_a"])
  })
})

describe("extractAppendedQuoteContext", () => {
  test("strips the base prefix and the \\n\\n separator", () => {
    const base = "A body"
    const rendered = 'A body\n\n<quoted-source id="msg_B">B body</quoted-source>'
    expect(extractAppendedQuoteContext(rendered, base)).toBe('<quoted-source id="msg_B">B body</quoted-source>')
  })
})
