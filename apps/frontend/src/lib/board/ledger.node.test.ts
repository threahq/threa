import { describe, expect, it } from "vitest"

import type { AttachmentSummary, LinkPreviewSummary } from "@threahq/types"

import type { CachedEvent } from "@/db"
import { formatFireTime } from "@/lib/dates"
import type { BoardEventRow } from "./board-event-rows"
import {
  coalesceLedgerItems,
  leadLine,
  ledgerEventContent,
  rowArtifacts,
  unreadMass,
  type EffectiveUnreadCtx,
  type UnreadCandidate,
} from "./ledger"

describe("leadLine", () => {
  it("returns plain text unchanged", () => {
    expect(leadLine("Shipping the ledger today", 80)).toBe("Shipping the ledger today")
  })

  it("truncates with an ellipsis only when longer than maxChars", () => {
    expect(leadLine("abcdefghij", 5)).toBe("abcde…")
    expect(leadLine("abcde", 5)).toBe("abcde")
  })

  it("drops heading markers", () => {
    expect(leadLine("## Decision\n\nWe ship", 80)).toBe("Decision")
  })

  it("drops blockquote markers", () => {
    expect(leadLine("> quoted thought", 80)).toBe("quoted thought")
  })

  it("renders mention markdown as @name", () => {
    expect(leadLine("[@alice](user:usr_1) can you look?", 80)).toBe("@alice can you look?")
  })

  it("cuts on code points, never mid-emoji", () => {
    const out = leadLine(`${"a".repeat(39)}😀 rest`, 40)
    expect(out).toBe(`${"a".repeat(39)}😀…`)
    expect([...out].every((c) => c.codePointAt(0)! < 0xd800 || c.codePointAt(0)! > 0xdfff)).toBe(true)
  })
})

describe("unreadMass", () => {
  const row = (id: string, authorId: string, chars: number): UnreadCandidate => ({
    id,
    authorId,
    createdAt: "2026-06-22T12:00:00.000Z",
    contentMarkdown: "x".repeat(chars),
  })
  const ctx = (unread: string[]): EffectiveUnreadCtx => ({
    currentUserId: "usr_me",
    fallbackStreamId: "stream_1",
    state: (_streamId, messageId) => (unread.includes(messageId) ? "unread" : "read"),
  })

  it("counts the unread rows", () => {
    const rows = [row("a", "usr_other", 600), row("b", "usr_other", 600), row("c", "usr_other", 5000)]
    expect(unreadMass(rows, ctx(["a", "b"]))).toEqual({ count: 2 })
  })

  it("excludes read rows and the viewer's own messages", () => {
    const rows = [row("a", "usr_me", 5000), row("b", "usr_other", 100)]
    expect(unreadMass(rows, ctx(["a", "b"]))).toEqual({ count: 1 })
  })
})

const preview = (overrides: Partial<LinkPreviewSummary>): LinkPreviewSummary => ({
  id: "lp_1",
  url: "https://www.example.com/a/b",
  title: null,
  description: null,
  imageUrl: null,
  faviconUrl: null,
  siteName: null,
  contentType: "website",
  position: 0,
  ...overrides,
})

const attachment = (id: string) => ({ id }) as AttachmentSummary

describe("rowArtifacts", () => {
  it("reports nothing for a bare message", () => {
    expect(rowArtifacts({})).toEqual({ attachmentCount: 0, firstLinkLabel: null })
  })

  it("counts attachments", () => {
    expect(rowArtifacts({ attachments: [attachment("att_1"), attachment("att_2")] })).toEqual({
      attachmentCount: 2,
      firstLinkLabel: null,
    })
  })

  it.each([
    ["message_link", "message"],
    ["memo_link", "memo"],
    ["conversation_link", "conversation"],
    ["delegation_link", "delegation"],
  ] as const)("labels an in-app %s preview with its kind noun", (contentType, noun) => {
    expect(
      rowArtifacts({ linkPreviews: [preview({ contentType, url: "https://app.threa.io/x", title: null })] })
        .firstLinkLabel
    ).toBe(noun)
  })

  it("uses a short title", () => {
    expect(rowArtifacts({ linkPreviews: [preview({ title: "Postgres upsert docs" })] }).firstLinkLabel).toBe(
      "Postgres upsert docs"
    )
  })
})

type Item = { kind: "message" | "event"; id: string }
const msg = (id: string): Item => ({ kind: "message", id })
const evt = (id: string): Item => ({ kind: "event", id })

describe("coalesceLedgerItems", () => {
  it("folds a run of three", () => {
    expect(coalesceLedgerItems([msg("m1"), evt("e1"), evt("e2"), evt("e3"), msg("m2")])).toEqual([
      msg("m1"),
      { kind: "event-group", events: [evt("e1"), evt("e2"), evt("e3")] },
      msg("m2"),
    ])
  })
})

describe("ledgerEventContent", () => {
  const ctx = { traceUrl: (sessionId: string) => `/w/ws_1/trace/${sessionId}` }

  function event(eventType: string, payload: unknown): CachedEvent {
    return {
      id: "evt_1",
      workspaceId: "ws_1",
      streamId: "stream_1",
      sequence: "1",
      _sequenceNum: 1,
      eventType: eventType as CachedEvent["eventType"],
      payload: payload as CachedEvent["payload"],
      actorId: null,
      actorType: null,
      createdAt: "2026-07-28T10:00:00.000Z",
      _cachedAt: 1,
    }
  }

  it("names the persona, its steps and duration, and links the trace", () => {
    const row: BoardEventRow = {
      kind: "session",
      key: "slot_1",
      sortMs: 0,
      streamId: "stream_1",
      events: [
        event("agent_session:started", { sessionId: "sess_1", personaName: "Ariadne" }),
        event("agent_session:completed", { sessionId: "sess_1", stepCount: 41, messageCount: 2, duration: 720_000 }),
      ],
    }
    expect(ledgerEventContent(row, ctx)).toEqual({
      key: "slot_1",
      kind: "session",
      label: "Ariadne",
      meta: "41 steps · 12m 0s",
      href: "/w/ws_1/trace/sess_1",
    })
  })

  it("carries a capture's TITLE and its memo descriptor (no href — the row previews in place)", () => {
    const row: BoardEventRow = {
      kind: "memo",
      key: "evt_1",
      sortMs: 0,
      streamId: "stream_1",
      event: event("memos:captured", {
        conversationId: "conv_1",
        memos: [
          {
            memoId: "memo_9",
            title: "Postgres upserts need the index",
            knowledgeType: "fact",
            sourceMessageIds: ["msg_1"],
          },
        ],
      }),
    }
    expect(ledgerEventContent(row, ctx)).toEqual({
      key: "evt_1",
      kind: "memo",
      label: "Memo: Postgres upserts need the index",
      memo: { memoId: "memo_9", title: "Postgres upserts need the index" },
    })
  })

  it("marks a cancelled follow-up cancelled and never links it", () => {
    const row: BoardEventRow = {
      kind: "followUp",
      key: "evt_1",
      sortMs: 0,
      streamId: "stream_1",
      cancelled: true,
      event: event("agent:follow_up_scheduled", {
        followUpId: "fu_1",
        note: "Chase the vendor quote",
        scheduledFor: "2026-08-01T09:00:00.000Z",
      }),
    }
    expect(ledgerEventContent(row, ctx)).toEqual({
      key: "evt_1",
      kind: "followUp",
      label: "Follow-up: Chase the vendor quote",
      meta: "cancelled",
    })
  })

  it("renders a fired follow-up's schedule as an absolute time, never a clamped countdown", () => {
    const scheduledFor = new Date(Date.now() - 5 * 24 * 60 * 60 * 1000)
    const row: BoardEventRow = {
      kind: "followUp",
      key: "evt_1",
      sortMs: 0,
      streamId: "stream_1",
      cancelled: false,
      event: event("agent:follow_up_scheduled", {
        followUpId: "fu_1",
        note: "Chase the vendor quote",
        scheduledFor: scheduledFor.toISOString(),
      }),
    }
    expect(ledgerEventContent(row, ctx)).toEqual({
      key: "evt_1",
      kind: "followUp",
      label: "Follow-up: Chase the vendor quote",
      meta: `fires ${formatFireTime(scheduledFor)}`,
    })
  })

  it.each([
    ["claim_expired", "Claim expired · Open again"],
    ["claim_released", "Claim released · Open again"],
    ["requeued", "Requeued · Open"],
    [undefined, "Open"],
  ] as const)("carries the delegation's %s reopen reason", (reason, label) => {
    const row: BoardEventRow = {
      kind: "delegation",
      key: "evt_1",
      sortMs: 0,
      streamId: "stream_1",
      event: event("delegation:created", { delegationId: "dlg_1", title: "Migrate", brief: "…", contextRefs: [] }),
      statusPatch: { delegationId: "dlg_1", status: "open", reason },
    }
    expect(ledgerEventContent(row, ctx).meta).toBe(label)
  })

  it("carries a delegation's title and its latest status", () => {
    const row: BoardEventRow = {
      kind: "delegation",
      key: "evt_1",
      sortMs: 0,
      streamId: "stream_1",
      event: event("delegation:created", {
        delegationId: "dlg_1",
        title: "Migrate the index",
        brief: "…",
        contextRefs: [],
        sourceConversationId: "conv_1",
      }),
      statusPatch: { delegationId: "dlg_1", status: "claimed" },
    }
    expect(ledgerEventContent(row, ctx)).toEqual({
      key: "evt_1",
      kind: "delegation",
      label: "Delegation: Migrate the index",
      meta: "Claimed",
    })
  })
})
