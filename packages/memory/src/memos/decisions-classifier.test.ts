import { describe, test, expect, mock } from "bun:test"
import type { AI, DecisionQuestion, GenerateDecisionsOptions } from "@threahq/agent-runtime"
import { KNOWLEDGE_TYPES } from "@threahq/types"
import { DecisionsMemoClassifier } from "./decisions-classifier"
import { DECISIONS_MODEL_ID } from "../decisions-model"
import type { ClassifiableConversation } from "./classifier"
import type { Memo } from "./repository"

type Answers = Record<string, number | string>

function createAI(answers: Answers, confidence = 0.92, probabilities: Record<string, number> = {}) {
  const calls: GenerateDecisionsOptions[] = []
  const generateDecisions = mock(async (options: GenerateDecisionsOptions) => {
    calls.push(options)
    const entries = Object.entries(options.questions as Record<string, DecisionQuestion>).map(([key, question]) => {
      const value = answers[key]
      if (question.type === "noul") {
        return [key, { type: "noul", noul: typeof value === "number" ? value : 0 }] as const
      }
      const choice = typeof value === "string" ? value : Object.keys((question as { criteria: object }).criteria)[0]
      return [key, { type: "choice", choice, probabilities, confidence }] as const
    })
    return { answers: Object.fromEntries(entries), usage: {} }
  })

  return { ai: { generateDecisions } as unknown as AI, calls }
}

const conversation: ClassifiableConversation = {
  id: "conv_test",
  topicSummary: "Rollback of the failed migration",
  participantIds: ["usr_01AAAAAAAA", "usr_01BBBBBBBB"],
}

const MESSAGES = '<message id="msg_1">We rolled back</message>\n<message id="msg_2">Agreed</message>'

function memo(): Memo {
  return {
    id: "memo_existing",
    title: "Rollback decision",
    abstract: "The team rolled the migration back.",
    knowledgeType: "decision",
    latestSourceAt: new Date("2026-09-10T08:00:00Z"),
  } as Memo
}

function openItem(): Memo {
  return {
    id: "memo_open",
    title: "Pelle renews the staging certificate",
    abstract: "Pelle took on renewing the staging TLS certificate before it expires.",
    knowledgeType: "action_item",
  } as Memo
}

const classify = (ai: AI, existingMemos: Memo[] = [], openActionItems: Memo[] = []) =>
  new DecisionsMemoClassifier(ai).classifyConversation(conversation, MESSAGES, existingMemos, openActionItems, {
    workspaceId: "wsp_test",
  })

describe("DecisionsMemoClassifier", () => {
  test("a produced decision is knowledge-worthy and runs on the decision model", async () => {
    const { ai, calls } = createAI({ worth: "decision" }, 0.94)

    expect({
      result: await classify(ai),
      model: calls[0].model,
      functionId: calls[0].telemetry?.functionId,
    }).toEqual({
      result: {
        isKnowledgeWorthy: true,
        shouldReviseExisting: false,
        revisionReason: null,
        confidence: 0.94,
        settlesOpenActionItem: false,
      },
      model: DECISIONS_MODEL_ID,
      functionId: "memo-classify-conversation",
    })
  })

  test("confidence is the belief that the conversation is worth capturing, not in the option picked", async () => {
    // Split evenly between two worthy options: near-certain worthiness that the
    // pick's own confidence would report as a coin flip and the caller's floor
    // would drop.
    const { ai } = createAI({ worth: "decision" }, 0.46, { decision: 0.46, learning: 0.45, social: 0.09 })

    expect((await classify(ai)).confidence).toBeCloseTo(0.91, 5)
  })

  test.each([["transient_status"], ["reaction_or_relay"], ["social"], ["unresolved"]])(
    "%s is not knowledge-worthy",
    async (choice) => {
      const { ai } = createAI({ worth: choice })
      const result = await classify(ai)
      expect(result.isKnowledgeWorthy).toBe(false)
    }
  )

  test.each(KNOWLEDGE_TYPES.map((type) => [type]))("%s is knowledge-worthy", async (choice) => {
    const { ai } = createAI({ worth: choice })
    const result = await classify(ai)
    expect(result.isKnowledgeWorthy).toBe(true)
  })

  test("revision is asked only when memos exist, and only lands above the floor", async () => {
    const none = createAI({ worth: "decision" })
    const weak = createAI({ worth: "decision", revise: 0.6 })
    const strong = createAI({ worth: "decision", revise: 0.8 })

    const results = {
      noMemos: await classify(none.ai),
      weak: await classify(weak.ai, [memo()]),
      strong: await classify(strong.ai, [memo()]),
    }

    expect({
      noMemosAsked: Object.keys(none.calls[0].questions),
      withMemosAsked: Object.keys(strong.calls[0].questions).sort(),
      revise: [results.noMemos, results.weak, results.strong].map((r) => r.shouldReviseExisting),
    }).toEqual({
      noMemosAsked: ["worth"],
      withMemosAsked: ["revise", "worth"],
      revise: [false, false, true],
    })
  })

  test("settling is asked in a call of its own, only when the stream has open items, and lands above its floor", async () => {
    const none = createAI({ worth: "social", settles: 0.9 })
    const weak = createAI({ worth: "social", settles: 0.5 })
    const strong = createAI({ worth: "social", settles: 0.65 })

    const results = {
      none: await classify(none.ai),
      weak: await classify(weak.ai, [], [openItem()]),
      strong: await classify(strong.ai, [], [openItem()]),
    }
    const asked = (calls: GenerateDecisionsOptions[]) =>
      calls.map((call) => ({
        questions: Object.keys(call.questions),
        state: Object.keys(call.state as object).sort(),
      }))
    const worthCall = {
      questions: ["worth"],
      state: ["existingMemos", "messageCount", "messages", "participants", "topic"],
    }

    expect({
      noItems: asked(none.calls),
      withItems: asked(strong.calls),
      openItemsShown: (strong.calls[1].state as { openActionItems: unknown }).openActionItems,
      settles: [results.none, results.weak, results.strong].map((r) => r.settlesOpenActionItem),
      worthy: [results.none, results.weak, results.strong].map((r) => r.isKnowledgeWorthy),
    }).toEqual({
      noItems: [worthCall],
      withItems: [
        worthCall,
        { questions: ["settles"], state: ["messageCount", "messages", "openActionItems", "participants", "topic"] },
      ],
      openItemsShown: [
        {
          title: "Pelle renews the staging certificate",
          abstract: "Pelle took on renewing the staging TLS certificate before it expires.",
        },
      ],
      settles: [false, false, true],
      worthy: [false, false, false],
    })
  })

  test("the state carries the conversation, its messages and the existing memos", async () => {
    const { ai, calls } = createAI({ worth: "decision" })
    await classify(ai, [memo()])

    expect(calls[0].state).toEqual({
      topic: "Rollback of the failed migration",
      participants: ["AAAAAAAA", "BBBBBBBB"],
      messageCount: 2,
      messages: MESSAGES,
      existingMemos: [
        {
          knowledgeType: "decision",
          title: "Rollback decision",
          abstract: "The team rolled the migration back.",
          asOf: "2026-09-10",
        },
      ],
    })
  })
})
