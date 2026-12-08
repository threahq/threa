import { describe, it, expect } from "vitest"
import type { AttachmentSummary, JSONContent } from "@threahq/types"
import type { CachedEvent } from "@/db"
import { contextItemsFromEvent } from "./rows"

const CTX = { workspaceId: "ws_1", streamId: "stream_thread", rootStreamId: "stream_root" }

function attachment(overrides: Partial<AttachmentSummary> & { id: string; mimeType: string }): AttachmentSummary {
  return { filename: "f", sizeBytes: 10, ...overrides }
}

function messageEvent(payload: Record<string, unknown>, createdAt = "2026-07-01T10:00:00.000Z"): CachedEvent {
  return {
    id: "event_1",
    workspaceId: "ws_1",
    streamId: "stream_thread",
    sequence: "42",
    _sequenceNum: 42,
    eventType: "message_created",
    payload,
    actorId: "usr_1",
    actorType: "user",
    createdAt,
    _cachedAt: 0,
  }
}

function doc(...content: JSONContent[]): JSONContent {
  return { type: "doc", content: [{ type: "paragraph", content }] }
}

describe("contextItemsFromEvent", () => {
  it("emits one row per artifact with the message's own timestamp and identity keys", () => {
    const rows = contextItemsFromEvent(
      messageEvent({
        messageId: "msg_1",
        contentMarkdown: "# Heading\nlook at [this](https://example.com/a)",
        contentJson: doc({
          type: "text",
          text: "this",
          marks: [{ type: "link", attrs: { href: "https://example.com/a" } }],
        }),
        attachments: [
          attachment({ id: "att_img", mimeType: "image/png" }),
          attachment({ id: "att_file", mimeType: "application/pdf" }),
        ],
      }),
      CTX
    )

    expect(rows.map((r) => r.key)).toEqual([
      "link:https://example.com/a:msg_1",
      "media:att_img:msg_1",
      "file:att_file:msg_1",
    ])
    expect(rows.map((r) => [r.category, r.refKind, r.refId])).toEqual([
      ["link", "url", "https://example.com/a"],
      ["media", "attachment", "att_img"],
      ["file", "attachment", "att_file"],
    ])
    expect(rows.every((r) => r.occurredAt === "2026-07-01T10:00:00.000Z")).toBe(true)
    expect(rows.every((r) => r.streamId === "stream_thread" && r.rootStreamId === "stream_root")).toBe(true)
    expect(rows.every((r) => r.sourceMessageId === "msg_1" && r.authorId === "usr_1")).toBe(true)
    // Snippet is the stripped first line (INV-60), not the raw markdown.
    expect(rows[0].snippet).toBe("Heading")
  })

  it("anchors memo rows on the first surviving source and the latest source's timestamp", () => {
    // msg_9 is cited first but deleted (absent from the window); msg_10 and
    // msg_11 survive, msg_11 being the later of the two.
    const sources = new Map<string, CachedEvent>([
      [
        "msg_10",
        {
          ...messageEvent({ messageId: "msg_10" }, "2026-06-01T09:00:00.000Z"),
          id: "e10",
          actorId: "usr_2",
          sequence: "50",
        },
      ],
      [
        "msg_11",
        {
          ...messageEvent({ messageId: "msg_11" }, "2026-06-01T09:30:00.000Z"),
          id: "e11",
          actorId: "usr_3",
          sequence: "51",
        },
      ],
    ])
    const rows = contextItemsFromEvent(
      {
        ...messageEvent({}, "2026-07-01T10:00:00.000Z"),
        eventType: "memos:captured",
        payload: {
          memos: [
            {
              memoId: "memo_1",
              title: "Decision",
              knowledgeType: "decision",
              sourceMessageIds: ["msg_10", "msg_11"],
            },
            // No resolvable source — the server skips it, so must we.
            { memoId: "memo_2", title: "Fact", knowledgeType: "fact", sourceMessageIds: [] },
            // PARTIALLY resolvable: the server resolves sources workspace-wide,
            // this sees only a window, so anchoring on the resolvable subset
            // would key the row differently and never reconcile. Skip it.
            {
              memoId: "memo_3",
              title: "Partial",
              knowledgeType: "context",
              sourceMessageIds: ["msg_9", "msg_10"],
            },
          ],
        },
      },
      CTX,
      sources
    )
    expect(rows.map((r) => [r.key, r.sourceMessageId, r.occurredAt, r.authorId, r.sequence])).toEqual([
      ["memo:memo_1:msg_10", "msg_10", "2026-06-01T09:30:00.000Z", "usr_3", "51"],
    ])
    expect(rows[0].detail).toEqual({ title: "Decision", knowledgeType: "decision" })
    expect(rows[0].snippet).toBe("Decision")
  })

  it("should emit one link row when hrefs differ only by fragment or tracking params, and none for a localhost href", () => {
    const link = (href: string): JSONContent => ({
      type: "text",
      text: href,
      marks: [{ type: "link", attrs: { href } }],
    })
    const rows = contextItemsFromEvent(
      messageEvent({
        messageId: "msg_1",
        contentMarkdown: "links",
        contentJson: doc(
          link("https://example.com/a#intro"),
          link("https://example.com/a?utm_source=mail"),
          link("http://localhost:3000/dev"),
          link("http://192.168.1.10/admin")
        ),
      }),
      CTX
    )

    expect(rows.map((r) => r.refId)).toEqual(["https://example.com/a#intro"])
  })

  it("emits a doc row per doc chip, never a link row", () => {
    const rows = contextItemsFromEvent(
      messageEvent({
        messageId: "msg_1",
        contentMarkdown: "see [Plan](doc:stream_doc1)",
        contentJson: doc(
          { type: "docEmbed", attrs: { docId: "stream_doc1", title: "Plan" } },
          { type: "docEmbed", attrs: { docId: "stream_doc1", title: "Plan" } }
        ),
      }),
      CTX
    )
    expect(rows.map((r) => [r.key, r.refKind, r.groupKey, r.anchorEventId, r.detail])).toEqual([
      ["doc:stream_doc1:msg_1", "doc", "stream_doc1", null, { title: "Plan" }],
    ])
  })

  /**
   * Parity seam: these are the exact keys `contextRowsForMessage`
   * (apps/backend/src/features/stream-context/extract.ts) produces for the same
   * message. Pinned as literals — the frontend test setup can't import backend
   * code, and the whole reconcile collapses if the two spellings drift.
   */
  it("produces the same keys the backend projection writes for the same message", () => {
    const rows = contextItemsFromEvent(
      messageEvent({
        messageId: "msg_parity",
        contentMarkdown: "see [docs](https://example.com/docs)",
        contentJson: doc({
          type: "text",
          text: "docs",
          marks: [{ type: "link", attrs: { href: "https://example.com/docs" } }],
        }),
        attachments: [
          attachment({ id: "att_1", mimeType: "image/gif" }),
          attachment({ id: "att_2", mimeType: "text/csv" }),
        ],
      }),
      CTX
    )
    expect(new Set(rows.map((r) => r.key))).toEqual(
      new Set(["link:https://example.com/docs:msg_parity", "media:att_1:msg_parity", "file:att_2:msg_parity"])
    )
  })
})
