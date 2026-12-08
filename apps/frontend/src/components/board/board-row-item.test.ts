import { describe, it, expect } from "vitest"
import type { RenderableMessage } from "@/components/message/message-item"
import type { BoardEventRow } from "@/lib/board/board-event-rows"
import {
  buildBoardRows,
  buildBranchedBoardRows,
  foldLedgerEventRows,
  injectBoardDayDividers,
  injectUnreadDivider,
  type BoardRow,
} from "./board-row-item"
import { localStartOfDayMs } from "@/lib/dates"
import { groupBranches, type BranchStreamNode, type BranchConversationView } from "@/lib/board/branch-grouping"

function msg(id: string, authorId: string, minute: number, streamId?: string): RenderableMessage {
  return {
    id,
    streamId,
    authorId,
    authorType: "user",
    contentMarkdown: id,
    reactions: {},
    createdAt: `2026-07-04T10:${String(minute).padStart(2, "0")}:00Z`,
  }
}

// The builders only read `kind` / `key` / `sortMs` / `streamId`, so the `event`
// field is a stub — kept off `@/db` to leave this a pure-logic test (no
// persistence import).
function memoEventRow(key: string, minute: number, streamId = "root"): BoardEventRow {
  const createdAt = `2026-07-04T10:${String(minute).padStart(2, "0")}:00Z`
  return {
    kind: "memo",
    key,
    sortMs: new Date(createdAt).getTime(),
    streamId,
    event: { id: key, createdAt },
  } as BoardEventRow
}

describe("buildBoardRows", () => {
  it("groups consecutive same-author messages as continuations", () => {
    const rows = buildBoardRows([msg("a", "u1", 0), msg("b", "u1", 1), msg("c", "u2", 2)], [])
    expect(rows.map((r) => (r.kind === "message" ? r.continuation : "event"))).toEqual([false, true, false])
  })

  it("an interleaved event row breaks a same-author continuation run", () => {
    // Two same-author messages that WOULD group, with an event between them by time.
    const rows = buildBoardRows([msg("a", "u1", 0), msg("b", "u1", 2)], [memoEventRow("evt", 1)])
    expect(rows.map((r) => r.kind)).toEqual(["message", "event", "message"])
    // The second message follows an event row, so it is not a continuation.
    const secondMessage = rows[2]
    expect(secondMessage.kind === "message" && secondMessage.continuation).toBe(false)
  })
})

describe("buildBranchedBoardRows continuation", () => {
  function streamNode(
    parentStreamId: string | null,
    rootStreamId: string | null,
    parentAnchorId: string | null
  ): BranchStreamNode {
    return { parentStreamId, rootStreamId, parentAnchorId }
  }

  it("a soft seam breaks a same-author continuation run", () => {
    // A flat two-message discussion migrated into a thread: the seam sits
    // between the runs and the post-seam message doesn't group.
    const streams = new Map([
      ["root", streamNode(null, null, null)],
      ["thread", streamNode("root", "root", "b")],
    ])
    const grouping = groupBranches(
      [msg("a", "u1", 0, "root"), msg("b", "u1", 1, "root"), msg("c", "u1", 2, "thread")],
      { streams, conversation: { streamId: "root" } }
    )
    const rows = buildBranchedBoardRows(grouping, [], new Map())
    expect(rows.map((r) => r.kind)).toEqual(["message", "message", "seam", "message"])
    const afterSeam = rows[3]
    expect(afterSeam.kind === "message" && afterSeam.continuation).toBe(false)
  })

  it("a lone opener continuing into a thread renders seamlessly (convert-to-thread)", () => {
    // The first reply to a lone post files into a thread by design — the thread
    // IS the conversation, so no seam row and continuation flows across.
    const streams = new Map([
      ["root", streamNode(null, null, null)],
      ["thread", streamNode("root", "root", "a")],
    ])
    const grouping = groupBranches([msg("a", "u1", 0, "root"), msg("b", "u1", 1, "thread")], {
      streams,
      conversation: { streamId: "root" },
    })
    const rows = buildBranchedBoardRows(grouping, [], new Map(), "a")
    expect(rows.map((r) => r.kind)).toEqual(["message", "message"])
    const reply = rows[1]
    expect(reply.kind === "message" && reply.continuation).toBe(true)
    expect(reply.kind === "message" && reply.displayDepth).toBe(0)
  })

  it("a branch group lands after its fork message and breaks a same-author continuation run", () => {
    // Two same-author messages that WOULD group, with a branch conversation
    // forked off the first — the group resets continuation like an event row.
    const streams = new Map([["root", streamNode(null, null, null)]])
    const grouping = groupBranches([msg("a", "u1", 0, "root"), msg("b", "u1", 1, "root")], {
      streams,
      conversation: { streamId: "root" },
    })
    const branch: BranchConversationView = {
      conversationId: "conv_child",
      threadStreamId: "thread_x",
      forkMessageId: "a",
      title: "GPU budget",
      displayDepth: 1,
      overflow: false,
      messages: [msg("c1", "u2", 2, "thread_x")],
      memberMessageIds: ["c1"],
      hiddenCount: 0,
      children: [],
    }
    const rows = buildBranchedBoardRows(grouping, [], new Map([["a", [branch]]]))
    expect(rows.map((r) => r.kind)).toEqual(["message", "branch-group", "message"])
    const second = rows[2]
    expect(second.kind === "message" && second.continuation).toBe(false)
  })

  it("splits orphan events across a soft seam by time", () => {
    const streams = new Map([
      ["root", streamNode(null, null, null)],
      ["thread", streamNode("root", "root", "b")],
    ])
    const grouping = groupBranches(
      [msg("a", "u1", 0, "root"), msg("b", "u2", 2, "root"), msg("c", "u2", 4, "thread")],
      { streams, conversation: { streamId: "root" } }
    )
    const rows = buildBranchedBoardRows(
      grouping,
      [memoEventRow("early", 1, "elsewhere"), memoEventRow("late", 5, "elsewhere")],
      new Map()
    )
    expect(rows.map((r) => (r.kind === "event" ? r.row.key : r.kind))).toEqual([
      "message",
      "early",
      "message",
      "seam",
      "message",
      "late",
    ])
  })
})

function msgAt(id: string, at: Date): RenderableMessage {
  return {
    id,
    authorId: "u1",
    authorType: "user",
    contentMarkdown: id,
    reactions: {},
    createdAt: at.toISOString(),
  }
}

function messageRow(id: string, at: Date): BoardRow {
  return { kind: "message", key: id, message: msgAt(id, at), continuation: false }
}

// Local-clock dates so the bucketing is asserted in the device timezone (INV-42),
// which is what the divider renders.
const day1Morning = new Date(2026, 6, 4, 9, 0, 0)
const day1Evening = new Date(2026, 6, 4, 23, 30, 0)
const day2Morning = new Date(2026, 6, 5, 0, 30, 0)

describe("injectBoardDayDividers", () => {
  it("inserts a divider between two calendar days, never above the first row", () => {
    const rows = injectBoardDayDividers([messageRow("a", day1Evening), messageRow("b", day2Morning)])
    expect(rows.map((r) => r.key)).toEqual(["a", `day:${localStartOfDayMs(day2Morning)}`, "b"])
  })

  it("a spanning grouping yields unique divider keys in non-decreasing day order", () => {
    // Base rows are globally time-sorted, thread runs are spliced in beside
    // their fork message — so a later-dated thread run sits between two earlier
    // base rows and must not open a day.
    const streams = new Map<string, BranchStreamNode>([
      ["root", { parentStreamId: null, rootStreamId: null, parentAnchorId: null }],
      ["tx", { parentStreamId: "root", rootStreamId: "root", parentAnchorId: "a" }],
      ["ty", { parentStreamId: "root", rootStreamId: "root", parentAnchorId: "b" }],
    ])
    const at = (id: string, streamId: string, date: Date): RenderableMessage => ({
      ...msgAt(id, date),
      streamId,
    })
    const grouping = groupBranches(
      [
        at("a", "root", day1Morning),
        at("b", "root", day1Evening),
        at("tx1", "tx", day2Morning),
        at("ty1", "ty", new Date(2026, 6, 5, 1, 0, 0)),
      ],
      { streams, conversation: { streamId: "root" } }
    )
    const rows = injectBoardDayDividers(buildBranchedBoardRows(grouping, [], new Map(), "a"))
    const keys = rows.map((r) => r.key)
    expect(new Set(keys).size).toBe(keys.length)
    const dayMs = rows.filter((r) => r.kind === "day").map((r) => r.dayStartMs)
    expect(dayMs).toEqual([...dayMs].sort((x, y) => x - y))
  })
})

describe("injectUnreadDivider", () => {
  it("inserts exactly one unread row immediately before the marker's message row", () => {
    const rows = injectUnreadDivider(
      [messageRow("a", day1Morning), messageRow("b", day1Evening), messageRow("c", day2Morning)],
      "b"
    )
    expect(rows.map((r) => r.key)).toEqual(["a", "unread", "b", "c"])
    expect(rows.filter((r) => r.kind === "unread")).toHaveLength(1)
  })
})

function foldSessionRow(key: string, minute: number, opts: { terminal?: boolean } = {}): BoardEventRow {
  const createdAt = `2026-07-04T10:${String(minute).padStart(2, "0")}:00Z`
  const events = [{ id: `${key}:started`, createdAt, eventType: "agent_session:started" }]
  if (opts.terminal) events.push({ id: `${key}:done`, createdAt, eventType: "agent_session:completed" })
  return { kind: "session", key, sortMs: new Date(createdAt).getTime(), streamId: "root", events } as BoardEventRow
}

describe("foldLedgerEventRows", () => {
  const rows = () =>
    buildBoardRows([msg("a", "u1", 0), msg("b", "u1", 4)], [memoEventRow("e1", 1), memoEventRow("e2", 2)])

  it("coalesces a run in the ledger region into one group row", () => {
    const folded = foldLedgerEventRows(rows(), "b")
    expect(folded.map((r) => r.kind)).toEqual(["message", "ledger-event-group", "message"])
    const group = folded[1]
    expect(group.kind === "ledger-event-group" && group.key).toBe("ledger-events:e1")
    expect(group.kind === "ledger-event-group" && group.rows.map((r) => r.key)).toEqual(["e1", "e2"])
  })

  it("keeps a still-running session row fully rendered in the ledger region", () => {
    const folded = foldLedgerEventRows(
      buildBoardRows([msg("a", "u1", 0), msg("b", "u1", 4)], [foldSessionRow("s1", 1)]),
      "b"
    )
    expect(folded.map((r) => r.kind)).toEqual(["message", "event", "message"])
  })
})
