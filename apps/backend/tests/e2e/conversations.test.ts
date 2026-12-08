/**
 * Conversation API E2E Tests
 *
 * Tests verify:
 * 1. List conversations by stream endpoint
 * 2. Get conversation by ID endpoint
 * 3. Status filtering
 * 4. Error responses for not found
 *
 * Note: Conversations are created asynchronously by the boundary extraction
 * worker when messages are sent. Tests wait for conversations to appear.
 */

import { describe, test, expect, setDefaultTimeout } from "bun:test"

// waitForConversations defaults to 45s; per-test timeout must stay above that
setDefaultTimeout(90_000)

import {
  TestClient,
  loginAs,
  createWorkspace,
  createScratchpad,
  sendMessage,
  listConversations,
  getConversation,
} from "../client"

const testRunId = Math.random().toString(36).substring(7)
const testEmail = (name: string) => `${name}-${testRunId}@test.com`

/**
 * Wait for at least one conversation to appear in the stream.
 * The boundary extraction worker processes messages asynchronously.
 */
async function waitForConversations(
  client: TestClient,
  workspaceId: string,
  streamId: string,
  options?: { timeoutMs?: number; minCount?: number }
): Promise<void> {
  // E2E runs many parallel files; the boundary queue can lag behind 15s under load
  const timeout = options?.timeoutMs ?? 45_000
  const minCount = options?.minCount ?? 1
  const start = Date.now()

  while (Date.now() - start < timeout) {
    const conversations = await listConversations(client, workspaceId, streamId)
    if (conversations.length >= minCount) {
      return
    }
    await new Promise((r) => setTimeout(r, 100))
  }

  throw new Error(`Timed out waiting for ${minCount} conversations after ${timeout}ms`)
}

describe("Conversation API E2E Tests", () => {
  describe("GET /api/workspaces/:workspaceId/streams/:streamId/conversations", () => {
    test("returns conversations after message is sent", async () => {
      const client = new TestClient()
      await loginAs(client, testEmail("conv-msg"), "Conv Msg Test")
      const workspace = await createWorkspace(client, `Conv Msg WS ${testRunId}`)
      const scratchpad = await createScratchpad(client, workspace.id, "off")

      await sendMessage(client, workspace.id, scratchpad.id, "Hello, this starts a conversation!")

      // Wait for boundary extraction to process
      await waitForConversations(client, workspace.id, scratchpad.id)

      const conversations = await listConversations(client, workspace.id, scratchpad.id)

      expect(conversations.length).toBeGreaterThanOrEqual(1)
      expect(conversations[0].id).toMatch(/^conv_/)
      expect(conversations[0].streamId).toBe(scratchpad.id)
      expect(conversations[0].workspaceId).toBe(workspace.id)
      expect(conversations[0].messageIds.length).toBeGreaterThanOrEqual(1)
      expect(conversations[0].status).toBe("active")
    })

    test("filters by status", async () => {
      const client = new TestClient()
      await loginAs(client, testEmail("conv-filter"), "Conv Filter Test")
      const workspace = await createWorkspace(client, `Conv Filter WS ${testRunId}`)
      const scratchpad = await createScratchpad(client, workspace.id, "off")

      await sendMessage(client, workspace.id, scratchpad.id, "Filter test message")
      await waitForConversations(client, workspace.id, scratchpad.id)

      // Filter for active conversations (which is the default status for new conversations)
      const activeConversations = await listConversations(client, workspace.id, scratchpad.id, {
        status: "active",
      })
      expect(activeConversations.length).toBeGreaterThanOrEqual(1)

      // Filter for resolved conversations (should be empty for new conversation)
      const resolvedConversations = await listConversations(client, workspace.id, scratchpad.id, {
        status: "resolved",
      })
      expect(resolvedConversations.length).toBe(0)
    })
  })

  describe("GET /api/workspaces/:workspaceId/conversations/:conversationId", () => {
    test("returns conversation by ID", async () => {
      const client = new TestClient()
      await loginAs(client, testEmail("conv-get"), "Conv Get Test")
      const workspace = await createWorkspace(client, `Conv Get WS ${testRunId}`)
      const scratchpad = await createScratchpad(client, workspace.id, "off")

      await sendMessage(client, workspace.id, scratchpad.id, "Get by ID test message")
      await waitForConversations(client, workspace.id, scratchpad.id)

      const conversations = await listConversations(client, workspace.id, scratchpad.id)
      const convId = conversations[0].id

      const conversation = await getConversation(client, workspace.id, convId)

      expect(conversation.id).toBe(convId)
      expect(conversation.streamId).toBe(scratchpad.id)
      expect(typeof conversation.temporalStaleness).toBe("number")
      expect(typeof conversation.effectiveCompleteness).toBe("number")
    })
  })
})
