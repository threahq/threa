import { describe, expect, test } from "bun:test"
import { classificationFingerprint } from "./classification-fingerprint"
import type { RecordMessage as Message } from "@threahq/record"
import type { Memo } from "./repository"

function message(overrides: Partial<Message> & { id: string }): Message {
  return {
    streamId: "stream_1",
    sequence: 1n,
    authorId: "usr_1",
    authorType: "user",
    contentJson: { type: "doc", content: [] },
    contentMarkdown: "hello",
    replyCount: 0,
    clientMessageId: null,
    sentVia: null,
    reactions: {},
    metadata: {},
    conversationIntent: null,
    editedAt: null,
    deletedAt: null,
    createdAt: new Date("2026-07-01T10:00:00Z"),
    ciphertext: null,
    envelope: null,
    e2eVersion: null,
    ...overrides,
  } as Message
}

function memo(overrides: Partial<Memo> & { id: string }): Memo {
  return {
    workspaceId: "ws_1",
    memoType: "conversation",
    sourceMessageId: null,
    sourceConversationId: "conv_1",
    title: "Cache ordering",
    abstract: "Static block goes first.",
    keyPoints: [],
    sourceMessageIds: [],
    participantIds: [],
    knowledgeType: "decision",
    tags: [],
    parentMemoId: null,
    status: "active",
    version: 1,
    revisionReason: null,
    authoredByKind: "agent",
    sourceSessionId: null,
    scope: "workspace",
    scopeUserId: null,
    createdAt: new Date("2026-07-01T10:00:00Z"),
    updatedAt: new Date("2026-07-01T10:00:00Z"),
    archivedAt: null,
    ...overrides,
  } as Memo
}

const conversation = {
  status: "resolved" as const,
  topicSummary: "Cache-prefix ordering",
  participantIds: ["usr_1", "usr_2"],
  messageIds: ["msg_1", "msg_2"],
}
const messages = [message({ id: "msg_1" }), message({ id: "msg_2" })]
const memos = [memo({ id: "memo_1" })]

const baseline = classificationFingerprint(conversation, messages, memos, [])

const openItem = (overrides: Partial<Memo> = {}) =>
  memo({
    id: "memo_open",
    sourceConversationId: "conv_other",
    knowledgeType: "action_item",
    cardVersion: 1,
    ...overrides,
  })

describe("classificationFingerprint", () => {
  test("is stable across passes when nothing has moved", () => {
    // Re-derived from freshly built inputs, as a later batch would do.
    const again = classificationFingerprint(
      { ...conversation, participantIds: ["usr_2", "usr_1"] },
      [message({ id: "msg_1" }), message({ id: "msg_2" })],
      [memo({ id: "memo_1" })],
      []
    )

    expect(again).toBe(baseline)
  })

  test("changes when a message is edited, though the id list is identical", () => {
    const changed = classificationFingerprint(
      conversation,
      [message({ id: "msg_1", editedAt: new Date("2026-07-02T09:00:00Z") }), message({ id: "msg_2" })],
      memos,
      []
    )

    expect(changed).not.toBe(baseline)
  })

  test("ignores the ordering of memos, open action items and participants", () => {
    const reordered = classificationFingerprint(
      { ...conversation, participantIds: ["usr_2", "usr_1"] },
      messages,
      [memo({ id: "memo_2" }), memo({ id: "memo_1" })],
      [openItem({ id: "memo_open_b" }), openItem({ id: "memo_open_a" })]
    )
    const forward = classificationFingerprint(
      conversation,
      messages,
      [memo({ id: "memo_1" }), memo({ id: "memo_2" })],
      [openItem({ id: "memo_open_a" }), openItem({ id: "memo_open_b" })]
    )

    expect(reordered).toBe(forward)
  })

  test("distinguishes a message the batch could not load from one it could", () => {
    const changed = classificationFingerprint(conversation, [message({ id: "msg_1" })], memos, [])

    expect(changed).not.toBe(baseline)
  })
})
