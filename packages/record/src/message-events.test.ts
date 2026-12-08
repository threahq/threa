import { describe, test, expect } from "bun:test"
import { bigIntReplacer } from "@threahq/backend-common"
import { parseMessagePayload, type RecordMessageCreatedPayload } from "./message-events"
import { AuthorTypes } from "@threahq/types"

describe("parseMessagePayload", () => {
  describe("modern format", () => {
    test("should parse valid modern payload", () => {
      const contentJson = {
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text: "Hello world" }] }],
      }
      const payload = {
        workspaceId: "ws_123",
        streamId: "stream_456",
        event: {
          id: "event_789",
          sequence: "42",
          actorType: "user",
          actorId: "usr_abc",
          payload: {
            messageId: "msg_def",
            contentMarkdown: "Hello world",
            contentJson,
          },
        },
      }

      const result = parseMessagePayload(payload)

      expect(result).toEqual({
        workspaceId: "ws_123",
        streamId: "stream_456",
        event: {
          id: "event_789",
          sequence: "42",
          actorType: "user",
          actorId: "usr_abc",
          payload: {
            messageId: "msg_def",
            contentMarkdown: "Hello world",
            contentJson,
            metadata: {},
          },
        },
      })
    })

    test("parses the message:edited payload shape", () => {
      const contentJson = { type: "doc", content: [{ type: "paragraph", content: [] }] }
      expect(
        parseMessagePayload({
          workspaceId: "ws_123",
          streamId: "stream_456",
          event: {
            id: "event_edit",
            sequence: "43",
            actorType: "user",
            actorId: "usr_abc",
            payload: {
              messageId: "msg_def",
              contentMarkdown: "Edited",
              contentJson,
              editedAt: new Date().toISOString(),
            },
          },
        })
      ).toEqual({
        workspaceId: "ws_123",
        streamId: "stream_456",
        event: {
          id: "event_edit",
          sequence: "43",
          actorType: "user",
          actorId: "usr_abc",
          payload: { messageId: "msg_def", contentMarkdown: "Edited", contentJson, metadata: {} },
        },
      })
    })

    test("should default missing optional fields", () => {
      const payload = {
        workspaceId: "ws_123",
        streamId: "stream_456",
        event: {
          payload: {
            messageId: "msg_def",
          },
        },
      }

      const result = parseMessagePayload(payload)

      expect(result).toEqual({
        workspaceId: "ws_123",
        streamId: "stream_456",
        event: {
          id: "",
          sequence: "0",
          actorType: "user",
          actorId: null,
          payload: {
            messageId: "msg_def",
            contentMarkdown: "",
            contentJson: null,
            metadata: {},
          },
        },
      })
    })
  })

  describe("invalid payloads", () => {
    test("should return null when workspaceId missing", () => {
      const payload = {
        streamId: "stream_456",
        event: { payload: { messageId: "msg_123" } },
      }
      const result = parseMessagePayload(payload)
      expect(result).toBeNull()
    })
  })

  describe("record payload", () => {
    test("should read back in full what a host writes as a record message:created payload", () => {
      const contentJson = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Hi" }] }] }
      const written: RecordMessageCreatedPayload = {
        workspaceId: "ws_123",
        streamId: "stream_456",
        event: {
          id: "event_789",
          sequence: 42n,
          actorType: AuthorTypes.USER,
          actorId: "usr_abc",
          payload: { messageId: "msg_def", contentMarkdown: "Hi", contentJson, metadata: { ref: "ext_1" } },
        },
      }
      const outboxColumn = (payload: Record<string, unknown>) => JSON.parse(JSON.stringify(payload, bigIntReplacer))

      expect(parseMessagePayload(outboxColumn(written))).toEqual({
        workspaceId: "ws_123",
        streamId: "stream_456",
        event: {
          id: "event_789",
          sequence: "42",
          actorType: "user",
          actorId: "usr_abc",
          payload: { messageId: "msg_def", contentMarkdown: "Hi", contentJson, metadata: { ref: "ext_1" } },
        },
      })
    })
  })
})
