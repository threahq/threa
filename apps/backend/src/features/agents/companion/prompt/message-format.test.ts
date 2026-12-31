import { describe, expect, test } from "bun:test"
import { AuthorTypes, StreamTypes } from "@threahq/types"
import type { MessageWithAttachments, StreamContext } from "../../context-builder"
import { formatMessagesWithTemporal } from "./message-format"

const baseTemporal = {
  currentTime: "2026-04-30T10:00:00Z",
  timezone: "UTC",
  utcOffset: "UTC+0",
  dateFormat: "YYYY-MM-DD" as const,
  timeFormat: "24h" as const,
}

const userMsg = (overrides: Partial<MessageWithAttachments> = {}): MessageWithAttachments =>
  ({
    id: "msg_user_1",
    streamId: "stream_x",
    sequence: "1",
    authorId: "user_alice",
    authorType: AuthorTypes.USER,
    contentJson: { type: "doc", content: [] },
    contentMarkdown: "Hello there",
    replyCount: 0,
    sentVia: null,
    reactions: {},
    metadata: {},
    editedAt: null,
    deletedAt: null,
    createdAt: new Date("2026-04-30T10:00:00Z"),
    ...overrides,
  }) as MessageWithAttachments

const baseContext: StreamContext = {
  streamType: StreamTypes.SCRATCHPAD,
  streamInfo: {
    id: "stream_x",
    name: "Ideas",
    description: null,
    slug: null,
  },
  conversationHistory: [],
  temporal: baseTemporal,
}

describe("formatMessagesWithTemporal — ID tagging for pointer URLs", () => {
  test("user messages get a [msg:… author:…] tag before the timestamp", () => {
    const formatted = formatMessagesWithTemporal(
      [userMsg()],
      baseContext,
      "persona_self",
      new Map([["user_alice", "Alice"]])
    )
    expect(formatted).toHaveLength(1)
    const content = formatted[0].content as string
    expect(content).toContain("[msg:msg_user_1 author:user_alice]")
    expect(content).toMatch(/^\[msg:msg_user_1 author:user_alice\] \[Date: [\d-]+\]\n\(10:00\) \[@Alice\] Hello there/)
    expect(content).toContain("Hello there")
  })

  test("attachment descriptions surface the attachment id and a per-prompt image index", () => {
    const msg = userMsg({
      attachments: [
        {
          id: "att_image_a",
          filename: "diagram.png",
          mimeType: "image/png",
          extraction: null,
        },
        {
          id: "att_pdf_a",
          filename: "report.pdf",
          mimeType: "application/pdf",
          extraction: null,
        },
        {
          id: "att_image_b",
          filename: "chart.png",
          mimeType: "image/png",
          extraction: null,
        },
      ],
    })

    const formatted = formatMessagesWithTemporal([msg], baseContext, "persona_self")
    const content = formatted[0].content as string

    expect(content).toContain("[Image: diagram.png (attach:att_image_a #1)]")
    expect(content).toContain("[Attachment: report.pdf (application/pdf, attach:att_pdf_a)]")
    expect(content).toContain("[Image: chart.png (attach:att_image_b #2)]")
  })
})

describe("formatMessagesWithTemporal — reactions awareness", () => {
  test("annotates a message with its reactions, naming reactors via the resolved actor map", () => {
    const msg = userMsg({ reactions: { ":+1:": ["user_alice"], ":tada:": ["persona_ariadne"] } })
    const actorNames = new Map([
      ["user_alice", "Alice"],
      ["persona_ariadne", "Ariadne"],
    ])

    const formatted = formatMessagesWithTemporal([msg], baseContext, "persona_self", actorNames)
    const content = formatted[0].content as string

    expect(content).toContain("[Reactions: :+1: by Alice; :tada: by Ariadne]")
  })
})

describe("formatMessagesWithTemporal — who said what", () => {
  const SELF = "persona_ariadne"
  const names = new Map([
    ["user_alice", "Alice"],
    ["bot_t3code", "T3Code"],
    ["persona_other", "Savant"],
  ])

  test("should make only the persona's own messages assistant turns and name every other author", () => {
    const history = [
      userMsg({ id: "msg_1", authorId: "user_alice", contentMarkdown: "hi" }),
      userMsg({
        id: "msg_2",
        authorId: "bot_t3code",
        authorType: AuthorTypes.BOT,
        contentMarkdown: "status: PR is ready",
      }),
      userMsg({
        id: "msg_3",
        authorId: "persona_other",
        authorType: AuthorTypes.PERSONA,
        contentMarkdown: "I can help",
      }),
      userMsg({ id: "msg_4", authorId: SELF, authorType: AuthorTypes.PERSONA, contentMarkdown: "On it" }),
    ]

    const formatted = formatMessagesWithTemporal(history, baseContext, SELF, names)

    expect(formatted).toEqual([
      { role: "user", content: "[msg:msg_1 author:user_alice] [Date: 2026-04-30]\n(10:00) [@Alice] hi" },
      { role: "user", content: "[msg:msg_2 author:bot_t3code] (10:00) [@T3Code] status: PR is ready" },
      { role: "user", content: "[msg:msg_3 author:persona_other] (10:00) [@Savant] I can help" },
      { role: "assistant", content: "[msg:msg_4 author:persona_ariadne] On it" },
    ])
  })

  test("should name an author from the stream's participants when the resolved actors leave them out", () => {
    const formatted = formatMessagesWithTemporal(
      [userMsg({ authorId: "user_bob" })],
      { ...baseContext, participants: [{ id: "user_bob", name: "Bob" }] },
      SELF,
      names
    )

    expect(formatted[0].content).toContain("[@Bob] Hello there")
  })

  test("should name authors without timestamps when the stream has no temporal context", () => {
    const formatted = formatMessagesWithTemporal(
      [userMsg({ authorId: "bot_t3code", authorType: AuthorTypes.BOT, contentMarkdown: "done" })],
      { ...baseContext, temporal: undefined },
      SELF,
      names
    )

    expect(formatted).toEqual([{ role: "user", content: "[msg:msg_user_1 author:bot_t3code] [@T3Code] done" }])
  })
})
