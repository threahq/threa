/**
 * Regression tests for message content round-trip fidelity.
 *
 * These tests ensure that markdown content sent to the API is returned
 * syntactically identical when retrieved. This establishes the contract
 * that must hold before/during/after the ProseMirror storage migration.
 *
 * Run with: bun test --preload ./tests/setup.ts tests/e2e/message-content-regression.test.ts
 */

import { describe, test, expect, beforeAll } from "bun:test"
import {
  TestClient,
  loginAs,
  createWorkspace,
  createScratchpad,
  createChannel,
  sendMessage,
  sendMessageWithAttachments,
  uploadAttachment,
  listEvents,
  joinWorkspace,
  joinStream,
  getWorkspaceBootstrap,
  type Workspace,
  type Stream,
  type User,
  type StreamEvent,
} from "../client"

const testRunId = Math.random().toString(36).substring(7)
const testEmail = (name: string) => `${name}-${testRunId}@test.com`

interface MessageCreatedPayload {
  messageId: string
  contentJson: unknown
  contentMarkdown: string
  attachments?: Array<{ id: string; filename: string; mimeType: string; sizeBytes: number }>
}

/**
 * Helper to create a message and retrieve it via events to verify round-trip.
 */
async function createAndRetrieveMessage(
  client: TestClient,
  workspaceId: string,
  streamId: string,
  content: string
): Promise<{ sentContent: string; retrievedContent: string }> {
  // Send message
  const message = await sendMessage(client, workspaceId, streamId, content)

  // Retrieve via events to get what's actually stored
  const events = await listEvents(client, workspaceId, streamId, ["message_created"])
  const messageEvent = events.find((e) => {
    const payload = e.payload as MessageCreatedPayload
    return payload.messageId === message.id
  })

  if (!messageEvent) {
    throw new Error(`Could not find message_created event for message ${message.id}`)
  }

  const payload = messageEvent.payload as MessageCreatedPayload
  return {
    sentContent: content,
    retrievedContent: payload.contentMarkdown,
  }
}

describe("Message Content Regression", () => {
  let client: TestClient
  let workspace: Workspace
  let stream: Stream
  let user: User

  beforeAll(async () => {
    client = new TestClient()
    user = await loginAs(client, testEmail("regression"), "Regression Test")
    workspace = await createWorkspace(client, `Regression WS ${testRunId}`)
    stream = await createScratchpad(client, workspace.id, "off") // Companion off to avoid noise
  })

  describe("Basic Formatting", () => {
    test("preserves nested formatting", async () => {
      const input = "This is **bold and *italic* text**"
      const { retrievedContent } = await createAndRetrieveMessage(client, workspace.id, stream.id, input)
      expect(retrievedContent).toBe(input)
    })
  })

  describe("Mentions and References", () => {
    test("preserves an unknown user mention as a bare slug", async () => {
      // No member named @kristoffer exists here, so the slug stays unresolved and
      // serializes back bare (INV-64 lenient-input fallback). A slug that resolves
      // comes back in pointer form instead — see the broadcast cases below.
      const input = "Hey @kristoffer check this"
      const { retrievedContent } = await createAndRetrieveMessage(client, workspace.id, stream.id, input)
      expect(retrievedContent).toBe(input)
    })

    test("resolves broadcast mentions to the canonical pointer form", async () => {
      // @here/@channel are well-known sentinels that always resolve (INV-64), so
      // unlike an unknown user/channel slug they come back in pointer form.
      const { retrievedContent } = await createAndRetrieveMessage(
        client,
        workspace.id,
        stream.id,
        "@here please review"
      )
      expect(retrievedContent).toBe("[@here](broadcast:here) please review")
    })
  })

  describe("Emoji", () => {
    test("normalizes unicode emoji to shortcodes", async () => {
      // Backend normalizes unicode emoji to shortcodes for consistent storage
      const input = "Hello 👋 world"
      const expected = "Hello :wave: world"
      const { retrievedContent } = await createAndRetrieveMessage(client, workspace.id, stream.id, input)
      expect(retrievedContent).toBe(expected)
    })
  })
})

describe("Message Content with Attachments", () => {
  let client: TestClient
  let workspace: Workspace
  let stream: Stream
  let user: User

  beforeAll(async () => {
    client = new TestClient()
    user = await loginAs(client, testEmail("attach-regression"), "Attach Regression Test")
    workspace = await createWorkspace(client, `Attach Regression WS ${testRunId}`)
    stream = await createScratchpad(client, workspace.id, "off")
  })

  test("preserves markdown content with attachment", async () => {
    const content = "**Important file:** See attached `document.txt`"
    const attachment = await uploadAttachment(client, workspace.id, {
      content: "Document content",
      filename: "document.txt",
      mimeType: "text/plain",
    })

    const message = await sendMessageWithAttachments(client, workspace.id, stream.id, content, [attachment.id])

    const events = await listEvents(client, workspace.id, stream.id, ["message_created"])
    const messageEvent = events.find((e) => {
      const payload = e.payload as MessageCreatedPayload
      return payload.messageId === message.id
    })

    expect(messageEvent).toBeDefined()
    const payload = messageEvent!.payload as MessageCreatedPayload
    expect(payload.contentMarkdown).toBe(content)
  })
})
