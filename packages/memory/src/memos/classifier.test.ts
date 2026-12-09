import type { AI, ConfigResolver } from "@threahq/agent-runtime"
import { describe, expect, mock, test } from "bun:test"
import { MessageFormatter } from "../message-formatter"
import { openActorDirectory } from "../open-host"
import { MemoClassifier, memoCaptureGate, type ClassifiableConversation } from "./classifier"
import { conversationClassificationWithOpenItemsSchema } from "./config"
import type { Memo } from "./repository"

const conversation: ClassifiableConversation = {
  id: "conv_test",
  topicSummary: "Staging certificate",
  participantIds: ["usr_01AAAAAAAA"],
}

const MESSAGES = '<message id="msg_1">Renewed it, good for another 90 days</message>'

const openItem = {
  id: "memo_open",
  title: "Pelle renews the staging certificate",
  abstract: "Pelle took on renewing the staging TLS certificate before it expires.",
  knowledgeType: "action_item",
} as Memo

function createClassifier(value: Record<string, unknown>) {
  const generateObject = mock(async (_params: { schema: unknown; messages: { content: string }[] }) => ({ value }))
  const classifier = new MemoClassifier(
    { generateObject } as unknown as AI,
    { resolve: async () => ({ modelId: "test:model", temperature: 0 }) } as unknown as ConfigResolver,
    new MessageFormatter(openActorDirectory)
  )
  return { classifier, generateObject }
}

const answer = { isKnowledgeWorthy: false, shouldReviseExisting: null, revisionReason: null, confidence: 0.9 }

describe("MemoClassifier — open action items", () => {
  test("open items get their own section after the conversation, and the answer reads the new field", async () => {
    const { classifier, generateObject } = createClassifier({ ...answer, settlesOpenActionItem: true })

    const result = await classifier.classifyConversation(conversation, MESSAGES, [], [openItem], {
      workspaceId: "ws_1",
    })
    const params = generateObject.mock.calls[0]![0]
    const prompt = params.messages[1]!.content
    const section = prompt.slice(prompt.indexOf("## Open action items in this stream"))

    expect({
      schema: params.schema === conversationClassificationWithOpenItemsSchema,
      sectionAfterMessages: prompt.indexOf(MESSAGES) < prompt.indexOf("## Open action items in this stream"),
      listsItem: section.includes(
        "1. Pelle renews the staging certificate\n   Pelle took on renewing the staging TLS certificate before it expires."
      ),
      asksSettles: section.includes("settlesOpenActionItem"),
      result,
    }).toEqual({
      schema: true,
      sectionAfterMessages: true,
      listsItem: true,
      asksSettles: true,
      result: {
        isKnowledgeWorthy: false,
        shouldReviseExisting: false,
        revisionReason: null,
        confidence: 0.9,
        settlesOpenActionItem: true,
      },
    })
  })
})

describe("memoCaptureGate", () => {
  const worthy = { isKnowledgeWorthy: true, shouldReviseExisting: false, confidence: 0.9, settlesOpenActionItem: false }

  test.each([
    ["should memorize a confident worthy conversation with no memo yet", worthy, false, "memorize"],
    ["should skip a conversation that is not worthy", { ...worthy, isKnowledgeWorthy: false }, false, "not_worthy"],
    [
      "should skip a worthy conversation below the confidence floor",
      { ...worthy, confidence: 0.5 },
      false,
      "low_confidence",
    ],
    ["should leave an existing memo alone when the classifier asks for no revision", worthy, true, "unchanged"],
    [
      "should memorize a revision even when the classifier calls it unworthy",
      { ...worthy, isKnowledgeWorthy: false, confidence: 0.2, shouldReviseExisting: true },
      true,
      "memorize",
    ],
    [
      "should memorize a settle even when the classifier calls it unworthy",
      { ...worthy, isKnowledgeWorthy: false, confidence: 0.2, settlesOpenActionItem: true },
      false,
      "memorize",
    ],
  ] as const)("%s", (_name, classification, hasExistingMemos, expected) => {
    expect(memoCaptureGate(classification, hasExistingMemos)).toBe(expected)
  })
})
