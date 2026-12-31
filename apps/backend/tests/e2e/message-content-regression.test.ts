import { describe, test, expect, beforeAll } from "bun:test"
import {
  TestClient,
  loginAs,
  createWorkspace,
  createScratchpad,
  sendMessage,
  sendMessageWithAttachments,
  updateMessage,
  deleteMessage,
  moveMessagesToThread,
  getWorkspaceBootstrap,
  uploadAttachment,
  listEvents,
  type Workspace,
  type Stream,
} from "../client"

const testRunId = Math.random().toString(36).substring(7)
const testEmail = (name: string) => `${name}-${testRunId}@test.com`

interface MessageCreatedPayload {
  messageId: string
  contentJson: unknown
  contentMarkdown: string
  attachments?: Array<{ id: string; filename: string; mimeType: string; sizeBytes: number }>
}

async function createAndRetrieveMessage(
  client: TestClient,
  workspaceId: string,
  streamId: string,
  content: string
): Promise<{ sentContent: string; retrievedContent: string }> {
  const message = await sendMessage(client, workspaceId, streamId, content)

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

  beforeAll(async () => {
    client = new TestClient()
    await loginAs(client, testEmail("regression"), "Regression Test")
    workspace = await createWorkspace(client, `Regression WS ${testRunId}`)
    stream = await createScratchpad(client, workspace.id, "off")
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
      const input = "Hey @kristoffer check this"
      const { retrievedContent } = await createAndRetrieveMessage(client, workspace.id, stream.id, input)
      expect(retrievedContent).toBe(input)
    })

    test("resolves broadcast mentions to the canonical pointer form", async () => {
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

  beforeAll(async () => {
    client = new TestClient()
    await loginAs(client, testEmail("attach-regression"), "Attach Regression Test")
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

  test("should send nothing a deleted message said, on any route that loads the stream", async () => {
    const attachment = await uploadAttachment(client, workspace.id, {
      content: "synthetic file body",
      filename: `secretfile-${testRunId}.txt`,
      mimeType: "text/plain",
    })
    const message = await sendMessageWithAttachments(client, workspace.id, stream.id, `firstdraft-${testRunId}`, [
      attachment.id,
    ])
    await updateMessage(client, workspace.id, message.id, `finaltext-${testRunId}`)
    const kept = await sendMessage(client, workspace.id, stream.id, `kept-${testRunId}`)
    const moved = await sendMessage(client, workspace.id, stream.id, `movedtext-${testRunId}`)
    await moveMessagesToThread(client, workspace.id, stream.id, kept.id, [moved.id])
    await deleteMessage(client, workspace.id, message.id)
    await deleteMessage(client, workspace.id, moved.id)

    const base = `/api/workspaces/${workspace.id}/streams/${stream.id}`
    const routes = {
      bootstrap: `${base}/bootstrap`,
      events: `${base}/events`,
      editEvents: `${base}/events?type=message_edited`,
      around: `${base}/events/around?messageId=${kept.id}`,
    }
    const seen = await Promise.all(
      Object.entries(routes).map(async ([route, path]) => {
        const { status, data } = await client.get<unknown>(path)
        const body = JSON.stringify(data)
        const secrets = ["firstdraft", "finaltext", "secretfile", "movedtext"].filter((word) =>
          body.includes(`${word}-${testRunId}`)
        )
        return [route, { status, secrets, marksDeleted: body.includes('"deletedAt":"') }]
      })
    )
    const clean = { status: 200, secrets: [], marksDeleted: true }
    expect(Object.fromEntries(seen)).toEqual({ bootstrap: clean, events: clean, editEvents: clean, around: clean })
    expect(JSON.stringify(await getWorkspaceBootstrap(client, workspace.id))).not.toContain(`finaltext-${testRunId}`)
    const events = await listEvents(client, workspace.id, stream.id, ["message_created"])
    expect(events.map((event) => (event.payload as MessageCreatedPayload).contentMarkdown)).toContain(
      `kept-${testRunId}`
    )
  }, 30_000)
})
