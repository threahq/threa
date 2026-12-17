import { describe, it, expect } from "vitest"
import type {
  ConversationMapConversation,
  ConversationMapDay,
  ConversationWithStaleness,
  StreamConversationMap,
  StreamEvent,
} from "@threahq/types"
import { annotateConversationRows, annotateConversationRevivals, type TimelineItem } from "../event-list"
import { foldForSearch } from "@/lib/fuzzy"

const NO_SETTLING: ReadonlySet<string> = new Set()
import {
  buildConversationOverlayModel,
  buildMessageConversationMap,
  conversationMatchesQuery,
  conversationsActiveOn,
  followMonthFolds,
  groupConversationList,
  keepNewestRows,
  recentWindowStart,
  sortConversationsByTemporalProximity,
  toggleMonthFold,
  type MonthFolds,
} from "./model"

function makeConversation(overrides: Partial<ConversationWithStaleness>): ConversationWithStaleness {
  return {
    id: "conv_1",
    streamId: "stream_123",
    workspaceId: "ws_1",
    messageIds: [],
    participantIds: [],
    secondaryMessageIds: [],
    topicSummary: null,
    summary: null,
    completenessScore: 1,
    confidence: 0.5,
    status: "active",
    parentConversationId: null,
    lastActivityAt: "2026-06-01T00:00:00.000Z",
    createdAt: "2026-06-01T00:00:00.000Z",
    updatedAt: "2026-06-01T00:00:00.000Z",
    temporalStaleness: 0,
    effectiveCompleteness: 1,
    ...overrides,
  }
}

function messageItem(messageId: string, extra?: Record<string, unknown>): TimelineItem {
  const event: StreamEvent = {
    id: `evt_${messageId}`,
    streamId: "stream_123",
    sequence: "1",
    eventType: "message_created",
    payload: { messageId, contentMarkdown: "hi", ...extra },
    actorId: "usr_1",
    actorType: "user",
    createdAt: "2026-06-01T00:00:00.000Z",
  }
  return { type: "event", event }
}

describe("buildConversationOverlayModel", () => {
  it("orders by createdAt, assigns palette slots, and indexes primary membership", () => {
    const conversations = [
      makeConversation({
        id: "conv_b",
        createdAt: "2026-06-02T00:00:00.000Z",
        messageIds: ["msg_3"],
      }),
      makeConversation({
        id: "conv_a",
        createdAt: "2026-06-01T00:00:00.000Z",
        messageIds: ["msg_1", "msg_2"],
        secondaryMessageIds: ["msg_3"],
      }),
    ]

    const model = buildConversationOverlayModel({
      streamId: "stream_123",
      map: undefined,
      listed: conversations,
      resolved: [],
      mapPending: false,
      recentMessageBudget: 50,
    })

    expect(model.conversations.map((c) => c.id)).toEqual(["conv_a", "conv_b"])
    expect(model.colorIndexById.get("conv_a")).toBe(0)
    expect(model.colorIndexById.get("conv_b")).toBe(1)
    expect(model.conversationIdByMessageId.get("msg_3")).toBe("conv_b")
    expect(model.conversationIdByMessageId.get("msg_1")).toBe("conv_a")
  })
})

describe("buildMessageConversationMap", () => {
  it("maps both primary and secondary members, with primary winning a conflict", () => {
    const conversations = [
      makeConversation({ id: "conv_a", messageIds: ["msg_1", "msg_2"], secondaryMessageIds: ["msg_3"] }),
      makeConversation({ id: "conv_b", messageIds: ["msg_3"] }),
    ]

    const map = buildMessageConversationMap(conversations)

    expect(map.get("msg_1")).toBe("conv_a")
    expect(map.get("msg_2")).toBe("conv_a")
    expect(map.get("msg_3")).toBe("conv_b")
  })

  it("resolves a cross-stream (thread) member of a root conversation", () => {
    const conversations = [
      makeConversation({
        id: "conv_root",
        streamId: "stream_123",
        messageIds: ["msg_root"],
        secondaryMessageIds: ["msg_thread_reply"],
      }),
    ]

    const map = buildMessageConversationMap(conversations)

    expect(map.get("msg_root")).toBe("conv_root")
    expect(map.get("msg_thread_reply")).toBe("conv_root")
  })
})

describe("sortConversationsByTemporalProximity", () => {
  it("ranks conversations by createdAt distance from the message, with stable chronological ties", () => {
    const conversations = [
      makeConversation({
        id: "conv_oldest",
        createdAt: "2026-06-01T09:00:00.000Z",
        lastActivityAt: "2026-06-01T10:01:00.000Z",
      }),
      makeConversation({
        id: "conv_after",
        createdAt: "2026-06-01T10:01:00.000Z",
        lastActivityAt: "2026-06-01T09:00:00.000Z",
      }),
      makeConversation({
        id: "conv_before",
        createdAt: "2026-06-01T09:59:00.000Z",
        lastActivityAt: "2026-06-01T08:00:00.000Z",
      }),
    ]

    const ranked = sortConversationsByTemporalProximity(conversations, "2026-06-01T10:00:00.000Z")

    expect(ranked.map((conversation) => conversation.id)).toEqual(["conv_before", "conv_after", "conv_oldest"])
    expect(conversations.map((conversation) => conversation.id)).toEqual(["conv_oldest", "conv_after", "conv_before"])
  })
})

describe("annotateConversationRows", () => {
  const model = buildConversationOverlayModel({
    streamId: "stream_123",
    map: undefined,
    listed: [
      makeConversation({
        id: "conv_a",
        createdAt: "2026-06-01T00:00:00.000Z",
        messageIds: ["msg_1", "msg_2", "msg_4"],
      }),
      makeConversation({ id: "conv_b", createdAt: "2026-06-02T00:00:00.000Z", messageIds: ["msg_3"] }),
    ],
    resolved: [],
    mapPending: false,
    recentMessageBudget: 50,
  })

  function annotations(items: TimelineItem[]) {
    return annotateConversationRows(items, model).map((item) =>
      item.type === "event" ? (item.conversationRow ?? null) : null
    )
  }

  it("stamps each message with its conversation and marks block starts where it changes", () => {
    const result = annotations([messageItem("msg_1"), messageItem("msg_2"), messageItem("msg_3"), messageItem("msg_4")])

    expect(result).toEqual([
      { conversationId: "conv_a", blockStart: true },
      { conversationId: "conv_a", blockStart: false },
      { conversationId: "conv_b", blockStart: true },
      { conversationId: "conv_a", blockStart: true },
    ])
  })
})

describe("annotateConversationRevivals", () => {
  function msg(messageId: string, createdAt: string): TimelineItem {
    return {
      type: "event",
      event: {
        id: `evt_${messageId}`,
        streamId: "stream_123",
        sequence: "1",
        eventType: "message_created",
        payload: { messageId, contentMarkdown: "hi" },
        actorId: "usr_1",
        actorType: "user",
        createdAt,
      },
    }
  }

  const conversationsById = new Map<string, ConversationWithStaleness>([
    ["conv_a", makeConversation({ id: "conv_a", topicSummary: "Pizza" })],
    ["conv_b", makeConversation({ id: "conv_b", topicSummary: "Bug" })],
  ])

  function revivals(items: TimelineItem[], membership: Record<string, string>) {
    return annotateConversationRevivals(items, new Map(Object.entries(membership)), conversationsById, NO_SETTLING).map(
      (item) => (item.type === "event" ? (item.revival ?? null) : null)
    )
  }

  it("marks a reopened conversation as a revival, anchored to its prior member time", () => {
    const items = [
      msg("a1", "2026-06-01T00:00:00.000Z"),
      msg("b1", "2026-06-01T00:01:00.000Z"),
      msg("a2", "2026-06-01T03:00:00.000Z"),
    ]
    const membership = { a1: "conv_a", b1: "conv_b", a2: "conv_a" }

    expect(revivals(items, membership)).toEqual([
      null,
      null,
      {
        conversationId: "conv_a",
        streamId: "stream_123",
        topicSummary: "Pizza",
        previousActivityAt: "2026-06-01T00:00:00.000Z",
      },
    ])
  })

  it("does not mark a contiguous run or a conversation's first appearance", () => {
    const items = [
      msg("a1", "2026-06-01T00:00:00.000Z"),
      msg("a2", "2026-06-01T00:01:00.000Z"),
      msg("b1", "2026-06-01T00:02:00.000Z"),
    ]
    const membership = { a1: "conv_a", a2: "conv_a", b1: "conv_b" }

    expect(revivals(items, membership)).toEqual([null, null, null])
  })
})

function mapRow(
  id: string,
  createdAt: string,
  overrides: Partial<ConversationMapConversation> = {}
): ConversationMapConversation {
  return {
    id,
    streamId: "stream_123",
    topicSummary: `Topic ${id}`,
    topicSummaryRevision: 1,
    status: "active" as const,
    createdAt,
    lastActivityAt: createdAt,
    messageCount: 2,
    ...overrides,
  }
}

function day(date: string, conversationId: string, count = 2): ConversationMapDay {
  return { day: date, conversationId, count, firstMessageId: `first_${conversationId}_${date}` }
}

describe("recentWindowStart", () => {
  it.each([
    { name: "no days", days: [], budget: 50, expected: null },
    {
      name: "one day over budget keeps that day",
      days: [day("2026-11-03", "a", 80)],
      budget: 50,
      expected: "2026-11-03",
    },
    {
      name: "walks back while the budget holds",
      days: [day("2026-11-01", "a", 30), day("2026-11-02", "b", 20), day("2026-11-03", "c", 25)],
      budget: 50,
      expected: "2026-11-02",
    },
    {
      name: "sums conversations sharing a day",
      days: [day("2026-11-01", "a", 10), day("2026-11-02", "b", 30), day("2026-11-02", "c", 30)],
      budget: 50,
      expected: "2026-11-02",
    },
    {
      name: "the whole stream fits",
      days: [day("2026-10-01", "a", 5), day("2026-11-02", "b", 5)],
      budget: 50,
      expected: "2026-10-01",
    },
  ])("should start the recent stretch at $expected when $name", ({ days, budget, expected }) => {
    expect(recentWindowStart(days, budget)).toBe(expected)
  })
})

describe("conversationsActiveOn", () => {
  it("should name the conversations with messages on loaded days whose members are not known yet", () => {
    const days = [day("2026-11-01", "a"), day("2026-11-01", "b"), day("2026-11-02", "c"), day("2026-11-03", "a")]
    expect(conversationsActiveOn(days, new Set(["2026-11-01", "2026-11-03"]), new Set(["b"]))).toEqual(["a"])
  })
})

describe("buildConversationOverlayModel with the stream map", () => {
  const map: StreamConversationMap = {
    conversations: [
      mapRow("conv_old", "2026-09-10T12:00:00.000Z"),
      mapRow("conv_mid", "2026-10-05T12:00:00.000Z"),
      mapRow("conv_thread", "2026-10-06T12:00:00.000Z", { streamId: "stream_thread" }),
      mapRow("conv_new", "2026-11-20T12:00:00.000Z", { topicSummary: "Newer title", topicSummaryRevision: 3 }),
    ],
    days: [
      day("2026-09-10", "conv_old"),
      day("2026-10-05", "conv_mid"),
      day("2026-10-06", "conv_thread"),
      day("2026-11-20", "conv_new"),
      day("2026-11-21", "conv_mid"),
    ],
  }
  const listed = [
    makeConversation({
      id: "conv_new",
      createdAt: "2026-11-20T12:00:00.000Z",
      topicSummary: "Older title",
      topicSummaryRevision: 2,
      messageIds: ["msg_n1", "msg_n2", "msg_n3"],
    }),
    makeConversation({ id: "conv_fresh", createdAt: "2026-11-22T12:00:00.000Z", messageIds: ["msg_f1"] }),
  ]
  const resolved = [makeConversation({ id: "conv_old", createdAt: "2026-09-10T12:00:00.000Z", messageIds: ["msg_o1"] })]
  const model = buildConversationOverlayModel({
    streamId: "stream_123",
    map,
    listed,
    resolved,
    mapPending: false,
    recentMessageBudget: 4,
  })

  it("should list the stream's own conversations from the map and the live list, coloured in creation order", () => {
    expect({
      ids: model.conversations.map((c) => c.id),
      colors: model.conversations.map((c) => model.colorIndexById.get(c.id)),
      newest: model.conversationsById.get("conv_new"),
      members: model.memberConversations.map((c) => c.id),
      membership: Object.fromEntries(model.conversationIdByMessageId),
    }).toEqual({
      ids: ["conv_old", "conv_mid", "conv_new", "conv_fresh"],
      colors: [0, 1, 2, 3],
      newest: {
        id: "conv_new",
        streamId: "stream_123",
        topicSummary: "Newer title",
        status: "active",
        createdAt: "2026-11-20T12:00:00.000Z",
        lastActivityAt: "2026-06-01T00:00:00.000Z",
        messageCount: 3,
      },
      members: ["conv_old", "conv_new", "conv_fresh"],
      membership: {
        msg_o1: "conv_old",
        msg_n1: "conv_new",
        msg_n2: "conv_new",
        msg_n3: "conv_new",
        msg_f1: "conv_fresh",
      },
    })
  })

  it("should give a stream of 50 or fewer the colours today's capped list gives it", () => {
    const all = Array.from({ length: 12 }, (_, n) =>
      makeConversation({ id: `conv_${n}`, createdAt: `2026-11-${String(n + 1).padStart(2, "0")}T12:00:00.000Z` })
    )
    const capped = buildConversationOverlayModel({
      streamId: "stream_123",
      map: undefined,
      listed: all,
      resolved: [],
      mapPending: false,
      recentMessageBudget: 50,
    })
    const withMap = buildConversationOverlayModel({
      streamId: "stream_123",
      map: { conversations: all.map((c) => mapRow(c.id, c.createdAt)), days: [] },
      listed: all,
      resolved: [],
      mapPending: false,
      recentMessageBudget: 50,
    })
    expect(Object.fromEntries(withMap.colorIndexById)).toEqual(Object.fromEntries(capped.colorIndexById))
  })

  it("should hold colours until the map answers, and list only conversations with messages", () => {
    const empty = makeConversation({ id: "conv_empty", createdAt: "2026-11-23T12:00:00.000Z", messageIds: [] })
    const sources = { streamId: "stream_123", listed: [...listed, empty], resolved, recentMessageBudget: 4 }
    const waiting = buildConversationOverlayModel({ ...sources, map: undefined, mapPending: true })
    const failed = buildConversationOverlayModel({ ...sources, map: undefined, mapPending: false })
    const answered = buildConversationOverlayModel({ ...sources, map, mapPending: false })
    expect({
      waiting: waiting.colorIndexById.size,
      failed: Object.fromEntries(failed.colorIndexById),
      listed: answered.conversations.map((c) => c.id),
      reassignable: answered.memberConversations.map((c) => c.id),
    }).toEqual({
      waiting: 0,
      failed: { conv_old: 0, conv_new: 1, conv_fresh: 2, conv_empty: 3 },
      listed: ["conv_old", "conv_mid", "conv_new", "conv_fresh"],
      reassignable: ["conv_old", "conv_new", "conv_fresh", "conv_empty"],
    })
  })

  it("should fold conversations that began before the recent stretch under their month, oldest first", () => {
    expect({
      recentFrom: model.recentFromDay,
      firstMessage: model.firstMessageIdById.get("conv_mid"),
      entries: groupConversationList(model).map((entry) =>
        entry.kind === "month"
          ? `${entry.month}: ${entry.conversations.map((c) => c.id).join(",")}`
          : entry.conversation.id
      ),
    }).toEqual({
      recentFrom: "2026-11-20",
      firstMessage: "first_conv_mid_2026-10-05",
      entries: ["2026-09: conv_old", "2026-10: conv_mid", "conv_new", "conv_fresh"],
    })
  })
})

describe("conversationMatchesQuery", () => {
  it.each([
    { title: "Café opening", query: "cafe", expected: true },
    { title: "Café opening", query: "  OPEN ", expected: true },
    { title: "Deploys", query: "", expected: true },
    { title: "Deploys", query: "pizza", expected: false },
  ])("should be $expected for '$query' against '$title'", ({ title, query, expected }) => {
    expect(conversationMatchesQuery(foldForSearch(title), query)).toBe(expected)
  })
})

describe("keepNewestRows", () => {
  const row = (id: string) => ({ ...mapRow(id, "2026-11-01T12:00:00.000Z"), topicSummary: id })
  const month = (name: string, ...ids: string[]) =>
    ({ kind: "month", month: name, count: ids.length, conversations: ids.map(row) }) as const
  const recent = (id: string) => ({ kind: "conversation", conversation: row(id) }) as const
  const shape = (entries: ReturnType<typeof keepNewestRows>["entries"]) =>
    entries.map((entry) =>
      entry.kind === "month"
        ? `${entry.month} ${entry.count}: ${entry.conversations.map((c) => c.id).join(",")}`
        : entry.conversation.id
    )

  it.each([
    { limit: 10, entries: ["2026-09 2: a,b", "2026-10 2: c,d", "e"], omitted: 0 },
    { limit: 4, entries: ["2026-09 2: b", "2026-10 2: c,d", "e"], omitted: 1 },
    { limit: 3, entries: ["2026-10 2: c,d", "e"], omitted: 2 },
    { limit: 1, entries: ["e"], omitted: 4 },
  ])("should keep the newest $limit rows and count the rest", ({ limit, entries, omitted }) => {
    const result = keepNewestRows([month("2026-09", "a", "b"), month("2026-10", "c", "d"), recent("e")], limit)
    expect({ entries: shape(result.entries), omitted: result.omitted }).toEqual({ entries, omitted })
  })
})

describe("month folds", () => {
  const on = (...months: string[]) => new Set(months)
  const folds = (open: string[], heldClosed: string[] = []): MonthFolds => ({
    open: new Set(open),
    heldClosed: new Set(heldClosed),
  })
  const plain = (state: MonthFolds) => ({ open: [...state.open].sort(), heldClosed: [...state.heldClosed].sort() })

  it.each([
    { name: "opens a month scrolled into", state: folds([]), auto: on("2026-10"), expected: folds(["2026-10"]) },
    {
      name: "keeps a month open after scrolling away",
      state: folds(["2026-10"]),
      auto: on(),
      expected: folds(["2026-10"]),
    },
    {
      name: "leaves a month closed by hand shut while it is on screen",
      state: folds([], ["2026-10"]),
      auto: on("2026-10"),
      expected: folds([], ["2026-10"]),
    },
    {
      name: "forgets the hand close once the month leaves the screen",
      state: folds([], ["2026-10"]),
      auto: on("2026-09"),
      expected: folds(["2026-09"]),
    },
  ])("should follow the screen: $name", ({ state, auto, expected }) => {
    expect(plain(followMonthFolds(state, auto))).toEqual(plain(expected))
  })

  it("should return the same folds when nothing changes", () => {
    const state = folds(["2026-10"])
    expect(followMonthFolds(state, on("2026-10"))).toBe(state)
  })

  it.each([
    { name: "opens a closed month", state: folds([]), month: "2026-10", auto: on(), expected: folds(["2026-10"]) },
    {
      name: "holds shut a month closed while on screen",
      state: folds(["2026-10"]),
      month: "2026-10",
      auto: on("2026-10"),
      expected: folds([], ["2026-10"]),
    },
    {
      name: "closes an off-screen month without holding it",
      state: folds(["2026-10"]),
      month: "2026-10",
      auto: on(),
      expected: folds([]),
    },
    {
      name: "reopens a held month",
      state: folds([], ["2026-10"]),
      month: "2026-10",
      auto: on("2026-10"),
      expected: folds(["2026-10"]),
    },
  ])("should toggle by hand: $name", ({ state, month, auto, expected }) => {
    expect(plain(toggleMonthFold(state, month, auto))).toEqual(plain(expected))
  })
})
