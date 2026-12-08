import type { AI, ConfigResolver } from "@threahq/agent-runtime"
import { describe, expect, it, mock } from "bun:test"
import { MessageFormatter } from "../message-formatter"
import { openActorDirectory } from "../open-host"

import {
  MEMO_GENERATED_KEY_POINTS_MAX,
  MEMO_GENERATED_TAGS_MAX,
  MEMO_MAX_PER_CONVERSATION,
  memoSetSchema,
} from "./config"
import { Memorizer, resolveSourceMessageIds } from "./memorizer"
import type { Memo } from "./repository"

const NOW = new Date("2025-03-01T12:00:00Z")

describe("resolveSourceMessageIds", () => {
  const messages = [
    { id: "msg_1", createdAt: new Date("2024-01-01T10:00:00Z") },
    { id: "msg_2", createdAt: new Date("2024-01-01T10:05:00Z") },
    { id: "msg_3", createdAt: new Date("2024-01-01T10:02:00Z") },
  ]

  it("drops invented ids the model never saw", () => {
    expect(resolveSourceMessageIds(["msg_2", "msg_hallucinated"], messages)).toEqual(["msg_2"])
  })

  it("anchors to the single most-recent message (not the whole conversation) when nothing valid is cited", () => {
    // msg_2 is newest by createdAt even though it isn't last in array order.
    expect(resolveSourceMessageIds(["msg_nope"], messages)).toEqual(["msg_2"])
    expect(resolveSourceMessageIds([], messages)).toEqual(["msg_2"])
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
})

describe("Memorizer — shape clamps", () => {
  it("should parse a memo set that is empty or overruns the memo, key point and tag caps when given to memoSetSchema", () => {
    const overrun = (max: number) => Array.from({ length: max + 1 }, (_, i) => `item ${i}`)
    const item = {
      title: "Title",
      abstract: "Abstract",
      knowledgeType: "decision",
      keyPoints: overrun(MEMO_GENERATED_KEY_POINTS_MAX),
      tags: overrun(MEMO_GENERATED_TAGS_MAX),
      sourceMessageIds: [],
      supersedesMemoIds: null,
      ownerUserId: null,
      dueAt: null,
    }

    expect({
      empty: memoSetSchema.safeParse({ memos: [], retiresMemoIds: null }).success,
      overrun: memoSetSchema.safeParse({
        memos: Array.from({ length: MEMO_MAX_PER_CONVERSATION + 1 }, () => item),
        retiresMemoIds: null,
      }).success,
    }).toEqual({ empty: true, overrun: true })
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

  it("drops an owner who is not a participant", async () => {
    const { result } = await memorize([generated({ ownerUserId: "usr_stranger" })])

    expect(result.memos[0]?.ownerUserId).toBeNull()
  })

  it("drops a due date that does not name a real instant rather than guess one", async () => {
    const { result } = await memorize([
      generated({ dueAt: "next Friday" }),
      generated({ dueAt: "2025-02-30T23:59:59+01:00" }),
      generated({ dueAt: "2025-03-07" }),
    ])

    expect(result.memos.map((m) => m.dueAt)).toEqual([null, null, null])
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
