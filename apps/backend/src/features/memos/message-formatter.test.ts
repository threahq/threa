import { describe, test, expect, mock, beforeEach, afterEach, spyOn } from "bun:test"
import { MessageFormatter } from "@threahq/memory"
import { threaActorDirectory } from "./threa-host"
import { UserRepository } from "../workspaces"
import { PersonaRepository } from "../agents"
import type { Message } from "../messaging"
import type { AttachmentWithExtraction } from "../attachments"
import type { Querier } from "../../db"

const mockFindUsersByIds = mock(() => Promise.resolve([] as { id: string; name: string }[]))
const mockFindPersonasByIds = mock(() => Promise.resolve([] as { id: string; name: string }[]))

const mockClient = {} as Querier

function createMessage(overrides: Partial<Message> = {}): Message {
  const contentMarkdown = overrides.contentMarkdown ?? "Hello, world!"
  return {
    id: "msg_123",
    streamId: "stream_123",
    sequence: 1n,
    authorId: "usr_123",
    authorType: "user",
    contentJson: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: contentMarkdown }] }] },
    contentMarkdown,
    replyCount: 0,
    reactions: {},
    metadata: {},
    conversationIntent: null,
    revision: 1,
    clientMessageId: null,
    sentVia: null,
    editedAt: null,
    deletedAt: null,
    createdAt: new Date("2024-01-01T10:00:00Z"),
    ciphertext: null,
    envelope: null,
    e2eVersion: null,
    ...overrides,
  }
}

describe("MessageFormatter", () => {
  let formatter: MessageFormatter

  beforeEach(() => {
    mockFindUsersByIds.mockReset()
    mockFindPersonasByIds.mockReset()

    mockFindUsersByIds.mockResolvedValue([])
    mockFindPersonasByIds.mockResolvedValue([])

    spyOn(UserRepository, "findByIds").mockImplementation(mockFindUsersByIds as any)
    spyOn(PersonaRepository, "findByIds").mockImplementation(mockFindPersonasByIds as any)

    formatter = new MessageFormatter(threaActorDirectory)
  })

  afterEach(() => mock.restore())

  test("should format messages with user author names", async () => {
    const messages = [
      createMessage({
        id: "msg_1",
        authorId: "usr_123",
        authorType: "user",
        contentMarkdown: "Hello!",
        createdAt: new Date("2024-01-01T10:00:00Z"),
      }),
    ]

    mockFindUsersByIds.mockResolvedValue([{ id: "usr_123", name: "Alice" }])

    const result = await formatter.formatMessages(mockClient, "ws_test", messages)

    expect(result).toBe(
      '<messages>\n<message authorType="user" authorId="usr_123" authorName="Alice" createdAt="2024-01-01T10:00:00.000Z">Hello!</message>\n</messages>'
    )
  })

  test("should use 'Unknown' for unresolved author IDs", async () => {
    const messages = [
      createMessage({
        id: "msg_1",
        authorId: "usr_deleted",
        authorType: "user",
        contentMarkdown: "Message from deleted user",
      }),
    ]

    mockFindUsersByIds.mockResolvedValue([])

    const result = await formatter.formatMessages(mockClient, "ws_test", messages)

    expect(result).toContain('authorName="Unknown"')
  })

  test("should escape XML special characters in message content", async () => {
    const messages = [
      createMessage({
        id: "msg_1",
        contentMarkdown: "if (a < b && c > d) { return <tag>; }",
      }),
    ]

    mockFindUsersByIds.mockResolvedValue([{ id: "usr_123", name: "Alice" }])

    const result = await formatter.formatMessages(mockClient, "ws_test", messages)

    expect(result).toContain("if (a &lt; b &amp;&amp; c &gt; d) { return &lt;tag&gt;; }")
    expect(result).not.toContain("<tag>")
  })

  test("includes message ids when includeIds is set (so the model can cite sources)", async () => {
    const messages = [createMessage({ id: "msg_1", authorId: "usr_123", authorType: "user", contentMarkdown: "Hi" })]
    mockFindUsersByIds.mockResolvedValue([{ id: "usr_123", name: "Alice" }])

    const result = await formatter.formatMessages(mockClient, "ws_test", messages, { includeIds: true })

    expect(result).toContain('<message id="msg_1" authorType="user"')
  })

  test("renders a relative age when relativeTo is set (durability anchoring for the memo pipeline)", async () => {
    const messages = [
      createMessage({
        id: "msg_1",
        authorId: "usr_123",
        authorType: "user",
        contentMarkdown: "Hi",
        createdAt: new Date("2024-01-01T10:00:00Z"),
      }),
    ]
    mockFindUsersByIds.mockResolvedValue([{ id: "usr_123", name: "Alice" }])

    const result = await formatter.formatMessages(mockClient, "ws_test", messages, {
      relativeTo: new Date("2024-01-03T10:00:00Z"),
    })

    expect(result).toContain('age="2 days ago"')
  })

  describe("formatMessagesInline", () => {
    test("should format messages in inline format without IDs", async () => {
      const messages = [
        createMessage({
          id: "msg_1",
          authorId: "usr_123",
          authorType: "user",
          contentMarkdown: "Hello!",
          createdAt: new Date("2024-01-01T10:00:00Z"),
        }),
        createMessage({
          id: "msg_2",
          authorId: "persona_456",
          authorType: "persona",
          contentMarkdown: "Hi there!",
          createdAt: new Date("2024-01-01T10:00:01Z"),
        }),
      ]

      mockFindUsersByIds.mockResolvedValue([{ id: "usr_123", name: "Alice" }])
      mockFindPersonasByIds.mockResolvedValue([{ id: "persona_456", name: "Ariadne" }])

      const result = await formatter.formatMessagesInline(mockClient, "ws_test", messages)

      expect(result).toBe(
        "[2024-01-01T10:00:00.000Z] [user] Alice: Hello!\n\n[2024-01-01T10:00:01.000Z] [persona] Ariadne: Hi there!"
      )
    })
  })

  describe("formatMessagesWithAttachments", () => {
    function createAttachment(overrides: Partial<AttachmentWithExtraction> = {}): AttachmentWithExtraction {
      return {
        id: "attach_123",
        workspaceId: "ws_123",
        streamId: "stream_123",
        messageId: "msg_123",
        uploadedBy: "usr_123",
        filename: "image.jpg",
        mimeType: "image/jpeg",
        sizeBytes: 1024,
        storageProvider: "s3" as const,
        storagePath: "/path/to/image.jpg",
        processingStatus: "completed" as const,
        safetyStatus: "clean" as const,
        e2eOnly: false,
        thumbnailStoragePath: null,
        width: null,
        height: null,
        normalizedAudioStoragePath: null,
        durationMs: null,
        waveform: null,
        createdAt: new Date("2024-01-01T10:00:00Z"),
        extraction: null,
        ...overrides,
      }
    }

    test("should include attachment extraction summary in message", async () => {
      const messages = [
        createMessage({
          id: "msg_1",
          authorId: "usr_123",
          authorType: "user",
          contentMarkdown: "What's in this image?",
          createdAt: new Date("2024-01-01T10:00:00Z"),
        }),
      ]

      const attachmentsMap = new Map<string, AttachmentWithExtraction[]>()
      attachmentsMap.set("msg_1", [
        createAttachment({
          id: "attach_1",
          messageId: "msg_1",
          filename: "fish.jpg",
          extraction: {
            contentType: "photo" as const,
            summary: "A colorful tropical fish swimming in a coral reef",
            fullText: null,
          },
        }),
      ])

      mockFindUsersByIds.mockResolvedValue([{ id: "usr_123", name: "Alice" }])

      const result = await formatter.formatMessagesWithAttachments(mockClient, "ws_test", messages, attachmentsMap)

      expect(result).toContain("What's in this image?")
      expect(result).toContain('<attachment filename="fish.jpg" contentType="photo">')
      expect(result).toContain("A colorful tropical fish swimming in a coral reef</attachment>")
    })

    test("should escape XML special characters in filenames and summaries", async () => {
      const messages = [
        createMessage({
          id: "msg_1",
          authorId: "usr_123",
          authorType: "user",
          contentMarkdown: "Look at this",
          createdAt: new Date("2024-01-01T10:00:00Z"),
        }),
      ]

      const attachmentsMap = new Map<string, AttachmentWithExtraction[]>()
      attachmentsMap.set("msg_1", [
        createAttachment({
          id: "attach_1",
          messageId: "msg_1",
          filename: 'file"with"quotes.jpg',
          extraction: {
            contentType: "photo" as const,
            summary: "Image with <brackets> & ampersand",
            fullText: null,
          },
        }),
      ])

      mockFindUsersByIds.mockResolvedValue([{ id: "usr_123", name: "Alice" }])

      const result = await formatter.formatMessagesWithAttachments(mockClient, "ws_test", messages, attachmentsMap)

      expect(result).toContain('filename="file&quot;with&quot;quotes.jpg"')
      expect(result).toContain("Image with &lt;brackets&gt; &amp; ampersand</attachment>")
    })
  })
})
