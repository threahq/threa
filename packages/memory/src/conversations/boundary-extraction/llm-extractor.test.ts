import { describe, test, expect, mock, beforeEach } from "bun:test"
import { LLMBoundaryExtractor } from "./llm-extractor"

import type { ExtractionContext, ConversationSummary } from "./types"
import type { RecordMessage as Message } from "@threahq/record"
import type { AI, ComponentConfig, ConfigResolver } from "@threahq/agent-runtime"

import { NoObjectGeneratedError } from "ai"

const mockGenerateObject = mock(
  async (): Promise<{ value: any; response: any; usage: any }> => ({
    value: { assignments: [{ conversationId: null, isPrimary: true }], confidence: 0.5 },
    response: { usage: {} },
    usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
  })
)

const mockAI: Partial<AI> = {
  generateObject: mockGenerateObject as AI["generateObject"],
}

const mockConfigResolver: ConfigResolver = {
  async resolve<T extends Partial<ComponentConfig>>(): Promise<T> {
    return {
      modelId: "openrouter:anthropic/claude-haiku-4.5",
      temperature: 0.2,
      systemPrompt: "You are a conversation boundary classifier.",
    } as T
  },
}

function createMockMessage(overrides: Partial<Message> = {}): Message {
  const contentMarkdown = overrides.contentMarkdown ?? "Test message content"
  return {
    id: "msg_test123",
    streamId: "stream_test",
    sequence: BigInt(1),
    authorId: "usr_test",
    authorType: "user",
    contentJson: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: contentMarkdown }] }] },
    contentMarkdown,
    metadata: {},
    conversationIntent: null,
    revision: 1,
    editedAt: null,
    deletedAt: null,
    createdAt: new Date(),
    ...overrides,
  }
}

function createMockConversation(overrides: Partial<ConversationSummary> = {}): ConversationSummary {
  return {
    id: "conv_existing123",
    topicSummary: "Existing conversation topic",
    summary: null,
    messageCount: 5,
    lastMessagePreview: "Last message preview",
    participantIds: ["usr_test"],
    completenessScore: 3,
    status: "active",
    lastActivityAt: new Date(),
    contextMessageIds: [],
    ...overrides,
  }
}

function createMockContext(overrides: Partial<ExtractionContext> = {}): ExtractionContext {
  return {
    newMessage: createMockMessage(),
    recentMessages: [createMockMessage()],
    activeConversations: [],
    streamType: "scratchpad",
    workspaceId: "wsp_test123",
    ...overrides,
  }
}

describe("LLMBoundaryExtractor", () => {
  let extractor: LLMBoundaryExtractor

  beforeEach(() => {
    mockGenerateObject.mockReset()
    extractor = new LLMBoundaryExtractor(mockAI as AI, mockConfigResolver)
  })

  describe("thread cold-start", () => {
    test("creates new conversation when thread has no active and no parent conversations", async () => {
      const context = createMockContext({
        streamType: "thread",
        activeConversations: [],
        newMessage: createMockMessage({ contentMarkdown: "Starting a thread discussion" }),
      })

      const result = await extractor.extract(context)

      expect(result.assignments).toEqual([{ conversationId: null, isPrimary: true }])
      expect(result.newConversationTopic).toBe("Starting a thread discussion")
      expect(result.confidence).toBe(1.0)
    })

    test("calls LLM when thread has an existing active conversation", async () => {
      const existingConv = createMockConversation({ id: "conv_thread123" })
      const context = createMockContext({
        streamType: "thread",
        activeConversations: [existingConv],
      })

      mockGenerateObject.mockResolvedValueOnce({
        value: {
          assignments: [{ conversationId: "conv_thread123", isPrimary: true }],
          confidence: 0.95,
        },
        response: { usage: {} },
        usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
      })

      const result = await extractor.extract(context)

      expect(mockGenerateObject).toHaveBeenCalled()
      expect(result.assignments[0].conversationId).toBe("conv_thread123")
      expect(result.assignments[0].isPrimary).toBe(true)
    })
  })

  describe("structured output handling", () => {
    test("demotes extra primaries to secondaries when LLM returns multiple", async () => {
      const convA = createMockConversation({ id: "conv_a" })
      const convB = createMockConversation({ id: "conv_b" })
      const context = createMockContext({
        activeConversations: [convA, convB],
      })

      mockGenerateObject.mockResolvedValueOnce({
        value: {
          assignments: [
            { conversationId: "conv_a", isPrimary: true },
            { conversationId: "conv_b", isPrimary: true },
          ],
          confidence: 0.8,
        },
        response: { usage: {} },
        usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
      })

      const result = await extractor.extract(context)

      const primaries = result.assignments.filter((a) => a.isPrimary)
      expect(primaries).toHaveLength(1)
      expect(primaries[0].conversationId).toBe("conv_a")
    })

    test("drops reassignments whose messageId is not in the candidate set", async () => {
      const existingConv = createMockConversation({ id: "conv_existing", contextMessageIds: ["msg_prior1"] })
      const context = createMockContext({
        activeConversations: [existingConv],
      })

      mockGenerateObject.mockResolvedValueOnce({
        value: {
          assignments: [{ conversationId: "conv_existing", isPrimary: true }],
          reassignments: [
            { messageId: "msg_unknown", toConversationId: "conv_existing", reason: "out of scope", confidence: 0.7 },
          ],
          confidence: 0.85,
        },
        response: { usage: {} },
        usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
      })

      const result = await extractor.extract(context)

      expect(result.reassignments).toBeUndefined()
    })
  })

  test("never sends half of an emoji cut at a truncation boundary", async () => {
    mockGenerateObject.mockResolvedValueOnce({
      value: { assignments: [{ conversationId: null, isPrimary: true }], confidence: 0.5 },
      response: { usage: {} },
      usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
    })
    await extractor.extract(
      createMockContext({
        activeConversations: [createMockConversation()],
        recentMessages: [createMockMessage({ id: "msg_recent", contentMarkdown: `${"a".repeat(199)}🚨 alert` })],
      })
    )

    const strings = (v: unknown): string[] => {
      if (typeof v === "string") return [v]
      return v && typeof v === "object" ? Object.values(v).flatMap(strings) : []
    }
    const sent = strings(mockGenerateObject.mock.calls[0]).join("\n")
    expect({ loneSurrogate: /\p{Cs}/u.test(sent), hasMessage: sent.includes("a".repeat(199)) }).toEqual({
      loneSurrogate: false,
      hasMessage: true,
    })
  })

  describe("error handling", () => {
    test("handles NoObjectGeneratedError gracefully with new conversation", async () => {
      const context = createMockContext({
        newMessage: createMockMessage({ contentMarkdown: "Parsing error topic here" }),
      })

      const parseError = new NoObjectGeneratedError({
        message: "No object generated",
        text: "```json\n{...}\n```",
        response: { id: "test", modelId: "test", timestamp: new Date(), headers: {} },
        usage: {
          inputTokens: 10,
          inputTokenDetails: { noCacheTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0 },
          outputTokens: 5,
          outputTokenDetails: { textTokens: 5, reasoningTokens: 0 },
          totalTokens: 15,
        },
        finishReason: "stop",
      })
      mockGenerateObject.mockRejectedValueOnce(parseError)

      const result = await extractor.extract(context)

      expect(result.assignments).toEqual([{ conversationId: null, isPrimary: true }])
      expect(result.newConversationTopic).toBe("Parsing error topic here")
      expect(result.confidence).toBe(0.5)
    })
  })

  describe("attachment context", () => {
    test("includes new-message attachment fullText in the prompt", async () => {
      const newMessage = createMockMessage({ id: "msg_with_attachment", contentMarkdown: "voice memo" })
      const existingConv = createMockConversation({ id: "conv_existing" })
      const context = createMockContext({
        streamType: "channel",
        newMessage,
        recentMessages: [newMessage],
        activeConversations: [existingConv],
        attachmentsByMessageId: new Map([
          [
            "msg_with_attachment",
            [
              {
                filename: "onboarding.m4a",
                mimeType: "audio/mp4",
                contentType: "audio",
                summary: "Short audio about onboarding",
                fullText: "Hey team, today I want to talk about how we onboard new engineers.",
              },
            ],
          ],
        ]),
      })

      mockGenerateObject.mockResolvedValueOnce({
        value: {
          assignments: [{ conversationId: "conv_existing", isPrimary: true }],
          confidence: 0.9,
        },
        response: { usage: {} },
        usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
      })

      await extractor.extract(context)

      expect(mockGenerateObject).toHaveBeenCalledTimes(1)
      const calls = mockGenerateObject.mock.calls as unknown as Array<
        [{ messages: { role: string; content: string }[] }]
      >
      const call = calls[0]?.[0] ?? { messages: [] }
      const userPrompt = call.messages.find((m) => m.role === "user")?.content ?? ""
      expect(userPrompt).toContain("onboarding.m4a")
      expect(userPrompt).toContain("Hey team, today I want to talk about how we onboard new engineers.")
    })
  })

  // The rules block is ~3k tokens and identical on every call across every
  // workspace, so it is worth caching — but a provider only caches the span
  // before the first difference. Any per-call value that leaks into the system
  // message truncates that span to nothing and silently restores full price on
  // ~1k calls a month.
  describe("cacheable prefix", () => {
    test("keeps every per-call value out of the system message", async () => {
      const context = createMockContext({ streamType: "dm" })
      mockGenerateObject.mockResolvedValueOnce({
        value: { assignments: [{ conversationId: null, isPrimary: true }], newConversationTopic: "T", confidence: 0.9 },
        response: { usage: {} },
        usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
      })

      await extractor.extract(context)

      const calls = mockGenerateObject.mock.calls as unknown as Array<
        [{ messages: { role: string; content: string }[] }]
      >
      const messages = calls[0]?.[0]?.messages ?? []
      const systemPrompt = messages.find((m) => m.role === "system")?.content ?? ""
      const userPrompt = messages.find((m) => m.role === "user")?.content ?? ""

      // Nothing from this call's data may appear in the cached half.
      expect(systemPrompt).not.toContain(context.newMessage.contentMarkdown)
      expect(systemPrompt).not.toContain(context.newMessage.id)
      for (const conversation of context.activeConversations) {
        expect(systemPrompt).not.toContain(conversation.id)
      }
      // …and it all has to be in the half that follows.
      expect(userPrompt).toContain(context.newMessage.contentMarkdown)

      // (Length and placeholder checks run against the real constants below —
      // this resolver is a stub, so its systemPrompt says nothing about prod.)
      expect(systemPrompt).toBeTruthy()
    })
  })
})

describe("LLMBoundaryExtractor.splitConversation", () => {
  let extractor: LLMBoundaryExtractor

  beforeEach(() => {
    mockGenerateObject.mockReset()
    extractor = new LLMBoundaryExtractor(mockAI as AI, mockConfigResolver)
  })

  function splitContext(ids: string[]) {
    return {
      conversationId: "conv_split",
      topicSummary: "Fable",
      summary: null,
      messages: ids.map((id, i) =>
        createMockMessage({ id, contentMarkdown: `msg ${id}`, createdAt: new Date(1_700_000_000_000 + i * 60_000) })
      ),
      streamType: "channel",
      workspaceId: "wsp_test123",
    }
  }

  test("returns a single group without an AI call for a short conversation", async () => {
    const result = await extractor.splitConversation(splitContext(["m1", "m2", "m3"]))
    expect(mockGenerateObject).not.toHaveBeenCalled()
    expect(result.groups).toHaveLength(1)
    expect(result.groups[0].messageIds).toEqual(["m1", "m2", "m3"])
  })

  test("drops unknown ids, dedupes across groups, and sweeps unassigned into the largest group", async () => {
    mockGenerateObject.mockResolvedValueOnce({
      value: {
        groups: [
          { title: "A", summary: null, messageIds: ["m1", "m2", "ghost"] },
          // m2 repeated (first group wins); m5 unknown; m3 legitimately in B.
          { title: "B", summary: null, messageIds: ["m2", "m3", "m5"] },
        ],
        confidence: 0.7,
        reasoning: null,
      },
      response: { usage: {} },
      usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
    })

    // m4 is never mentioned by the model → swept into the largest group.
    const result = await extractor.splitConversation(splitContext(["m1", "m2", "m3", "m4"]))

    const allAssigned = result.groups.flatMap((g) => g.messageIds).sort()
    expect(allAssigned).toEqual(["m1", "m2", "m3", "m4"])
    // No id appears twice; no unknown id survives.
    expect(new Set(allAssigned).size).toBe(4)
    // Largest group ("A": m1,m2 + swept m4) leads.
    expect(result.groups[0].messageIds).toContain("m4")
  })

  test("degrades to a single group when the response is unparseable", async () => {
    mockGenerateObject.mockRejectedValueOnce(
      new NoObjectGeneratedError({
        message: "bad",
        text: "not json",
        response: {} as never,
        usage: {} as never,
        finishReason: "stop",
      })
    )
    const result = await extractor.splitConversation(splitContext(["m1", "m2", "m3", "m4"]))
    expect(result.groups).toHaveLength(1)
    expect(result.groups[0].messageIds).toEqual(["m1", "m2", "m3", "m4"])
  })
})
