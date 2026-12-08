import type { AI, ConfigResolver } from "@threahq/agent-runtime"
import { describe, expect, it, mock } from "bun:test"
import { MessageFormatter } from "../message-formatter"
import { openActorDirectory } from "../open-host"
import { getMemorizerSystemPrompt, memoSetSchema, MEMO_MAX_PER_CONVERSATION, MEMO_TITLE_MAX_CHARS } from "./config"
import { Memorizer, resolveSourceMessageIds } from "./memorizer"
import type { Memo } from "./repository"

const NOW = new Date("2025-03-01T12:00:00Z")

describe("getMemorizerSystemPrompt", () => {
  it("should inject the supplied date in YYYY-MM-DD format for UTC", () => {
    const prompt = getMemorizerSystemPrompt("UTC", undefined, NOW)

    expect(prompt).toContain("\nToday: 2025-03-01")
  })

  it("should use author timezone for date formatting", () => {
    const prompt = getMemorizerSystemPrompt("Pacific/Auckland", undefined, NOW)

    expect(prompt).toContain("\nToday: 2025-03-02")
  })

  it("should default to UTC when no timezone provided", () => {
    const prompt = getMemorizerSystemPrompt(undefined, undefined, NOW)

    expect(prompt).toContain("\nToday: 2025-03-01")
  })

  it("keeps the date and language rule in the tail, so the block above them is a stable cache prefix", () => {
    // Two renderings that differ in both timezone and canonical language must
    // share everything up to the tail — that shared span is what the provider
    // caches, and it has to clear the 1024-token floor to cache at all.
    const sv = getMemorizerSystemPrompt("Europe/Stockholm", "Swedish", NOW)
    const en = getMemorizerSystemPrompt("America/New_York", null, NOW)

    let shared = 0
    while (shared < Math.min(sv.length, en.length) && sv[shared] === en[shared]) shared++

    // ~4.6 chars/token on this prose; 4800 chars is comfortably over the floor.
    expect(shared).toBeGreaterThan(4800)
    expect(sv.slice(0, shared)).toContain("NEVER INVERT A CONCLUSION")
    expect(sv.slice(shared)).toContain("Swedish")
    expect(sv.slice(shared)).toMatch(/Today: \d{4}-\d{2}-\d{2}\nTimezone: Europe\/Stockholm$/)
  })

  it("names the author's timezone, so a relative deadline can be read against a message's day", () => {
    expect(getMemorizerSystemPrompt("Pacific/Auckland", undefined, NOW)).toMatch(/\nTimezone: Pacific\/Auckland$/)
    expect(getMemorizerSystemPrompt(undefined, undefined, NOW)).toMatch(/\nTimezone: UTC$/)
  })

  it("should contain normalization guidance", () => {
    const prompt = getMemorizerSystemPrompt(undefined, undefined, NOW)

    expect(prompt).toContain("RESOLVE PRONOUNS")
    expect(prompt).toContain("ANCHOR DATES")
  })

  it("should steer toward terse, single-topic extraction rather than summarization", () => {
    const prompt = getMemorizerSystemPrompt(undefined, undefined, NOW)

    expect(prompt).toContain("ONE TOPIC PER MEMO")
    expect(prompt).toContain("EXTRACT, DON'T SUMMARIZE")
    expect(prompt).toContain("BE TERSE")
  })

  it("should instruct the model not to translate the conversation's language", () => {
    const prompt = getMemorizerSystemPrompt(undefined, undefined, NOW)

    expect(prompt).toContain("WRITE IN THE CONVERSATION'S LANGUAGE")
    expect(prompt).toContain("Do NOT translate")
  })

  it("should force a canonical memo language when one is configured", () => {
    const prompt = getMemorizerSystemPrompt("UTC", "English", NOW)

    expect(prompt).toContain("WRITE EVERY MEMO IN English")
    expect(prompt).not.toContain("WRITE IN THE CONVERSATION'S LANGUAGE")
  })
})

describe("memoSetSchema", () => {
  const validMemo = {
    title: "Use ULIDs for all entity ids",
    abstract: "The team standardized on prefixed ULIDs for every entity.",
    knowledgeType: "decision" as const,
    keyPoints: [],
    tags: ["ids"],
    sourceMessageIds: ["msg_1"],
    supersedesMemoIds: null,
    ownerUserId: null,
    dueAt: null,
  }

  it("accepts a set of single-topic memos", () => {
    const result = memoSetSchema.safeParse({
      memos: [validMemo, { ...validMemo, title: "Second topic" }],
      retiresMemoIds: null,
    })
    expect(result.success).toBe(true)
  })

  it("accepts an empty set (nothing worth remembering)", () => {
    const result = memoSetSchema.safeParse({ memos: [], retiresMemoIds: null })
    expect(result.success).toBe(true)
  })

  it("should accept more memos than the per-conversation cap, so an overrun never fails the whole set", () => {
    const tooMany = Array.from({ length: MEMO_MAX_PER_CONVERSATION + 1 }, (_, i) => ({
      ...validMemo,
      title: `Topic ${i}`,
    }))
    const result = memoSetSchema.safeParse({ memos: tooMany, retiresMemoIds: null })
    expect(result.success).toBe(true)
  })

  it("rejects an unknown knowledge type", () => {
    const result = memoSetSchema.safeParse({ memos: [{ ...validMemo, knowledgeType: "gossip" }], retiresMemoIds: null })
    expect(result.success).toBe(false)
  })
})

describe("resolveSourceMessageIds", () => {
  const messages = [
    { id: "msg_1", createdAt: new Date("2024-01-01T10:00:00Z") },
    { id: "msg_2", createdAt: new Date("2024-01-01T10:05:00Z") },
    { id: "msg_3", createdAt: new Date("2024-01-01T10:02:00Z") },
  ]

  it("keeps only the cited ids that were actually shown to the model", () => {
    expect(resolveSourceMessageIds(["msg_1", "msg_3"], messages)).toEqual(["msg_1", "msg_3"])
  })

  it("drops invented ids the model never saw", () => {
    expect(resolveSourceMessageIds(["msg_2", "msg_hallucinated"], messages)).toEqual(["msg_2"])
  })

  it("anchors to the single most-recent message (not the whole conversation) when nothing valid is cited", () => {
    // msg_2 is newest by createdAt even though it isn't last in array order.
    expect(resolveSourceMessageIds(["msg_nope"], messages)).toEqual(["msg_2"])
    expect(resolveSourceMessageIds([], messages)).toEqual(["msg_2"])
  })

  it("returns no anchor when there are no messages", () => {
    expect(resolveSourceMessageIds(["whatever"], [])).toEqual([])
  })
})

describe("Memorizer — supersession targets", () => {
  it("lets a new conversation retire a stream memo it was shown, and drops ids it never saw", async () => {
    const generateObject = mock(async (_params: { messages: { content: string }[] }) => ({
      value: {
        memos: [
          {
            title: "Pro costs $9 per user",
            abstract: "They cut Pro to $9 per user with 20% off annual plans.",
            knowledgeType: "decision",
            keyPoints: [],
            tags: [],
            sourceMessageIds: [],
            supersedesMemoIds: ["memo_price", "memo_invented"],
          },
        ],
      },
    }))
    const memorizer = new Memorizer(
      { generateObject } as unknown as AI,
      { resolve: async () => ({ modelId: "test:model", temperature: 0 }) } as unknown as ConfigResolver,
      new MessageFormatter(openActorDirectory)
    )
    const streamMemo = {
      id: "memo_price",
      title: "Pro costs $12",
      abstract: "Pro is $12 per user.",
      keyPoints: ["Annual plans get 20% off"],
      knowledgeType: "decision",
    } as Memo

    const {
      memos: [memo],
    } = await memorizer.memorizeConversation("<message/>", {
      memoryContext: [streamMemo],
      content: [],
      workspaceId: "ws_1",
      now: NOW,
    })

    expect({
      supersedesMemoIds: memo?.supersedesMemoIds,
      shownWithId: generateObject.mock.calls[0]?.[0].messages[1]?.content.includes(
        "[memo_price] (decision) Pro costs $12\n   Pro is $12 per user.\n   - Annual plans get 20% off"
      ),
    }).toEqual({ supersedesMemoIds: ["memo_price"], shownWithId: true })
  })
})

describe("Memorizer — retiring finished action items", () => {
  const shownMemo = (id: string, knowledgeType: Memo["knowledgeType"]) =>
    ({ id, title: id, abstract: id, keyPoints: [], knowledgeType }) as unknown as Memo

  function memorizerAnswering(value: unknown) {
    return new Memorizer(
      { generateObject: async () => ({ value }) } as unknown as AI,
      { resolve: async () => ({ modelId: "test:model", temperature: 0 }) } as unknown as ConfigResolver,
      new MessageFormatter(openActorDirectory)
    )
  }

  it("should keep only shown action items, dropping unknown ids and durable knowledge", async () => {
    const memorizer = memorizerAnswering({
      memos: [],
      retiresMemoIds: ["memo_todo_stream", "memo_todo_conversation", "memo_decision", "memo_invented"],
    })

    const result = await memorizer.reviseMemo("<message/>", {
      memoryContext: [shownMemo("memo_todo_stream", "action_item"), shownMemo("memo_decision", "decision")],
      existingMemos: [shownMemo("memo_todo_conversation", "action_item")],
      content: [],
      workspaceId: "ws_1",
      now: NOW,
    })

    expect(result).toEqual({ memos: [], retiresMemoIds: ["memo_todo_stream", "memo_todo_conversation"] })
  })

  it("should leave an action item to the memo that hands it on rather than retire it bare", async () => {
    const handOver = {
      title: "Pelle sends the signed DPA",
      abstract: "Pelle took over sending the signed DPA.",
      knowledgeType: "action_item",
      keyPoints: [],
      tags: [],
      sourceMessageIds: [],
      supersedesMemoIds: ["memo_todo"],
    }
    const memorizer = memorizerAnswering({ memos: [handOver], retiresMemoIds: ["memo_todo"] })

    const { retiresMemoIds } = await memorizer.memorizeConversation("<message/>", {
      memoryContext: [shownMemo("memo_todo", "action_item")],
      content: [],
      workspaceId: "ws_1",
      now: NOW,
    })

    expect(retiresMemoIds).toEqual([])
  })

  it("should keep an action item open when the memo cap drops the memo handing it on", async () => {
    const memo = (title: string, knowledgeType: string, supersedesMemoIds: string[] | null = null) => ({
      title,
      abstract: title,
      knowledgeType,
      keyPoints: [],
      tags: [],
      sourceMessageIds: [],
      supersedesMemoIds,
    })
    const durable = Array.from({ length: MEMO_MAX_PER_CONVERSATION }, (_, i) => memo(`Decision ${i + 1}`, "decision"))
    const memorizer = memorizerAnswering({
      memos: [...durable, memo("Pelle sends the signed DPA", "action_item", ["memo_todo"])],
      retiresMemoIds: ["memo_todo"],
    })

    const result = await memorizer.memorizeConversation("<message/>", {
      memoryContext: [shownMemo("memo_todo", "action_item")],
      content: [],
      workspaceId: "ws_1",
      now: NOW,
    })

    expect({ titles: result.memos.map((m) => m.title), retiresMemoIds: result.retiresMemoIds }).toEqual({
      titles: durable.map((m) => m.title),
      retiresMemoIds: [],
    })
  })
})

describe("Memorizer — shape clamps", () => {
  it("keeps a memo whose title or lists overrun the asked-for size, trimmed to the limits", async () => {
    const longTitle = "Decision: ".padEnd(MEMO_TITLE_MAX_CHARS + 40, "x")
    const generated = {
      title: longTitle,
      abstract: "A decision with a verbose title.",
      knowledgeType: "decision",
      keyPoints: ["one", "two", "three", "four"],
      tags: ["a", "b", "c", "d", "e", "f"],
      sourceMessageIds: [],
      supersedesMemoIds: null,
      ownerUserId: null,
      dueAt: null,
    }
    expect(memoSetSchema.safeParse({ memos: [generated], retiresMemoIds: null }).success).toBe(true)

    const memorizer = new Memorizer(
      { generateObject: async () => ({ value: { memos: [generated], retiresMemoIds: null } }) } as unknown as AI,
      { resolve: async () => ({ modelId: "test:model", temperature: 0 }) } as unknown as ConfigResolver,
      new MessageFormatter(openActorDirectory)
    )
    const {
      memos: [memo],
    } = await memorizer.memorizeConversation("<message/>", {
      memoryContext: [],
      content: [],
      workspaceId: "ws_1",
      now: NOW,
    })

    expect({ title: memo?.title, keyPoints: memo?.keyPoints, tags: memo?.tags }).toEqual({
      title: longTitle.slice(0, MEMO_TITLE_MAX_CHARS),
      keyPoints: ["one", "two", "three"],
      tags: ["a", "b", "c", "d", "e"],
    })
  })

  it("should keep durable knowledge before action items when the set overruns the memo cap", async () => {
    const generated = (title: string, knowledgeType: string) => ({
      title,
      abstract: title,
      knowledgeType,
      keyPoints: [],
      tags: [],
      sourceMessageIds: [],
      supersedesMemoIds: null,
    })
    const memos = [
      generated("Todo 1", "action_item"),
      generated("Decision 1", "decision"),
      generated("Todo 2", "action_item"),
      generated("Procedure 1", "procedure"),
      generated("Todo 3", "action_item"),
      generated("Todo 4", "action_item"),
      generated("Decision 2", "decision"),
    ]
    const memorizer = new Memorizer(
      { generateObject: async () => ({ value: { memos, retiresMemoIds: null } }) } as unknown as AI,
      { resolve: async () => ({ modelId: "test:model", temperature: 0 }) } as unknown as ConfigResolver,
      new MessageFormatter(openActorDirectory)
    )

    const result = await memorizer.memorizeConversation("<message/>", {
      memoryContext: [],
      content: [],
      workspaceId: "ws_1",
      now: NOW,
    })

    expect(result.memos.map((m) => m.title)).toEqual(["Decision 1", "Procedure 1", "Decision 2", "Todo 1", "Todo 2"])
  })
})

describe("Memorizer — prompt filling", () => {
  it("should put participant names and messages into both prompts verbatim, whatever placeholders or $ patterns they hold", async () => {
    const generateObject = mock(async (_params: { messages: { content: string }[] }) => ({
      value: { memos: [], retiresMemoIds: null },
    }))
    const memorizer = new Memorizer(
      { generateObject } as unknown as AI,
      { resolve: async () => ({ modelId: "test:model", temperature: 0 }) } as unknown as ConfigResolver,
      new MessageFormatter(openActorDirectory)
    )
    const messages = "<message>costs $& and $$5, see $` and $'</message>"
    const context = {
      memoryContext: [],
      content: [],
      workspaceId: "ws_1",
      participants: [{ id: "usr_odd", name: "A$'B {{MESSAGES}}" }],
      now: NOW,
    }

    await memorizer.memorizeConversation(messages, context)
    await memorizer.reviseMemo(messages, context)
    const prompts = generateObject.mock.calls.map((call) => call[0].messages[1]?.content ?? "")

    expect(
      prompts.map((prompt) => ({
        participant: prompt.includes("## Participants\n- A$'B {{MESSAGES}} (id: usr_odd)\n"),
        messages: prompt.includes(messages),
      }))
    ).toEqual([
      { participant: true, messages: true },
      { participant: true, messages: true },
    ])
  })
})

describe("Memorizer — action item owner and due date", () => {
  const participants = [
    { id: "usr_ada", name: "Ada" },
    { id: "usr_bea", name: "Bea" },
  ]

  const generated = (fields: Record<string, unknown>) => ({
    title: "Ada sends the signed contract",
    abstract: "Ada sends the signed contract to the vendor.",
    knowledgeType: "action_item",
    keyPoints: [],
    tags: [],
    sourceMessageIds: [],
    supersedesMemoIds: null,
    ownerUserId: null,
    dueAt: null,
    ...fields,
  })

  async function memorize(memos: unknown[], shown: Memo[] = []) {
    const generateObject = mock(async (_params: { messages: { content: string }[] }) => ({
      value: { memos, retiresMemoIds: null },
    }))
    const memorizer = new Memorizer(
      { generateObject } as unknown as AI,
      { resolve: async () => ({ modelId: "test:model", temperature: 0 }) } as unknown as ConfigResolver,
      new MessageFormatter(openActorDirectory)
    )
    const result = await memorizer.memorizeConversation("<message/>", {
      memoryContext: shown,
      content: [],
      workspaceId: "ws_1",
      participants,
      now: NOW,
    })
    return { result, prompt: generateObject.mock.calls[0]?.[0].messages[1]?.content ?? "" }
  }

  it("keeps an owner who is a participant and a due date that names a real instant", async () => {
    const { result, prompt } = await memorize([
      generated({ ownerUserId: "usr_ada", dueAt: "2025-03-07T23:59:59+01:00" }),
    ])

    expect({
      owner: result.memos[0]?.ownerUserId,
      dueAt: result.memos[0]?.dueAt?.toISOString(),
      listsParticipants: prompt.includes("## Participants\n- Ada (id: usr_ada)\n- Bea (id: usr_bea)"),
    }).toEqual({ owner: "usr_ada", dueAt: "2025-03-07T22:59:59.000Z", listsParticipants: true })
  })

  it("drops an owner who is not a participant", async () => {
    const { result } = await memorize([generated({ ownerUserId: "usr_stranger" })])

    expect(result.memos[0]?.ownerUserId).toBeNull()
  })

  it("drops both fields on a memo that is not an action item", async () => {
    const { result } = await memorize([
      generated({ knowledgeType: "decision", ownerUserId: "usr_ada", dueAt: "2025-03-07T23:59:59+01:00" }),
    ])

    expect({ owner: result.memos[0]?.ownerUserId, dueAt: result.memos[0]?.dueAt }).toEqual({
      owner: null,
      dueAt: null,
    })
  })

  it("drops a due date that does not name a real instant rather than guess one", async () => {
    const { result } = await memorize([
      generated({ dueAt: "next Friday" }),
      generated({ dueAt: "2025-02-30T23:59:59+01:00" }),
      generated({ dueAt: "2025-03-07" }),
    ])

    expect(result.memos.map((m) => m.dueAt)).toEqual([null, null, null])
  })

  it("keeps the new owner on a hand-over that supersedes the old action item", async () => {
    const old = {
      id: "memo_todo",
      title: "Bea sends",
      abstract: "Bea sends",
      keyPoints: [],
      knowledgeType: "action_item",
    }
    const { result } = await memorize(
      [generated({ ownerUserId: "usr_ada", supersedesMemoIds: ["memo_todo"] })],
      [old as unknown as Memo]
    )

    expect({ owner: result.memos[0]?.ownerUserId, supersedes: result.memos[0]?.supersedesMemoIds }).toEqual({
      owner: "usr_ada",
      supersedes: ["memo_todo"],
    })
  })
})

describe("Memorizer — owner carried across a hand-over from another conversation", () => {
  it("keeps the superseded item's owner when they are not a participant, and shows the model that owner", async () => {
    const owed = {
      id: "memo_dpa",
      title: "Cleo sends the DPA",
      abstract: "Cleo sends the signed DPA to legal.",
      keyPoints: [],
      knowledgeType: "action_item",
      ownerUserId: "usr_cleo",
    } as unknown as Memo
    const generateObject = mock(async (_params: { messages: { content: string }[] }) => ({
      value: {
        memos: [
          {
            title: "Cleo sends the DPA by Monday",
            abstract: "Cleo sends the signed DPA to legal, now due Monday.",
            knowledgeType: "action_item",
            keyPoints: [],
            tags: [],
            sourceMessageIds: [],
            supersedesMemoIds: ["memo_dpa"],
            ownerUserId: "usr_cleo",
            dueAt: null,
          },
          {
            title: "Cleo reviews the SOW",
            abstract: "Cleo reviews the SOW.",
            knowledgeType: "action_item",
            keyPoints: [],
            tags: [],
            sourceMessageIds: [],
            supersedesMemoIds: null,
            ownerUserId: "usr_cleo",
            dueAt: null,
          },
        ],
        retiresMemoIds: null,
      },
    }))
    const memorizer = new Memorizer(
      { generateObject } as unknown as AI,
      { resolve: async () => ({ modelId: "test:model", temperature: 0 }) } as unknown as ConfigResolver,
      new MessageFormatter(openActorDirectory)
    )
    const result = await memorizer.memorizeConversation("<message/>", {
      memoryContext: [owed],
      content: [],
      workspaceId: "ws_1",
      participants: [
        { id: "usr_ada", name: "Ada" },
        { id: "usr_bob", name: "Bob" },
      ],
      now: NOW,
    })
    const prompt = generateObject.mock.calls[0]?.[0].messages[1]?.content ?? ""

    expect({
      owners: result.memos.map((m) => m.ownerUserId),
      showsOwner: prompt.includes("[memo_dpa] (action_item, owner: usr_cleo) Cleo sends the DPA"),
    }).toEqual({ owners: ["usr_cleo", null], showsOwner: true })
  })
})
