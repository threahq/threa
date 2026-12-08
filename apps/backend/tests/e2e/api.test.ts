/**
 * E2E API tests - black box testing via HTTP.
 *
 * The test server starts automatically via setup.ts preload.
 * Run with: bun test --preload ./tests/setup.ts tests/e2e/
 */

import { describe, test, expect } from "bun:test"
import {
  TestClient,
  loginAs,
  createWorkspace,
  createScratchpad,
  createChannel,
  sendMessage,
  listEvents,
  addReaction,
  updateMessage,
  deleteMessage,
  getWorkspaceBootstrap,
  getUserId,
  joinWorkspace,
} from "../client"

// Generate unique identifier for this test run to avoid collisions
const testRunId = Math.random().toString(36).substring(7)
const testEmail = (name: string) => `${name}-${testRunId}@test.com`

describe("API E2E Tests", () => {
  describe("Authentication", () => {
    test("should reject unauthenticated requests", async () => {
      const client = new TestClient()
      const { status } = await client.get("/api/workspaces")
      expect(status).toBe(401)
    })
  })

  describe("Workspaces", () => {
    test("should create and retrieve workspace", async () => {
      const client = new TestClient()
      await loginAs(client, testEmail("workspace"), "Workspace Test")

      const workspace = await createWorkspace(client, `Test Workspace ${testRunId}`)

      expect(workspace.id).toMatch(/^ws_/)
      expect(workspace.name).toBe(`Test Workspace ${testRunId}`)
      expect(workspace.slug).toMatch(/^test-workspace-/)

      // Retrieve it
      const { status, data } = await client.get<{ workspace: typeof workspace }>(`/api/workspaces/${workspace.id}`)
      expect(status).toBe(200)
      expect(data.workspace.id).toBe(workspace.id)
    })

    test("should carry a control-plane tier push into the bootstrap, internal callers only", async () => {
      const client = new TestClient()
      await loginAs(client, testEmail("wstier"), "WS Tier Test")
      const workspace = await createWorkspace(client, `Tier Test WS ${testRunId}`)
      const body = { workspaceId: workspace.id, tier: "connect" }

      const unauthenticated = await client.post("/internal/workspace-tier", body)
      const pushed = await client.internalRequest("POST", "/internal/workspace-tier", body)
      const bootstrap = await getWorkspaceBootstrap(client, workspace.id)

      expect({
        unauthenticated: unauthenticated.status,
        pushed: pushed.status,
        tier: bootstrap.workspace.tier,
      }).toEqual({ unauthenticated: 401, pushed: 204, tier: "connect" })
    })
  })

  describe("Messages", () => {
    test("should send and retrieve messages", async () => {
      const client = new TestClient()
      const user = await loginAs(client, testEmail("messages"), "Messages Test")
      const workspace = await createWorkspace(client, `Msg WS ${testRunId}`)
      const userId = await getUserId(client, workspace.id, user.id)
      const scratchpad = await createScratchpad(client, workspace.id)

      const message = await sendMessage(client, workspace.id, scratchpad.id, `Hello ${testRunId}!`)

      expect(message.id).toMatch(/^msg_/)
      expect(message.contentMarkdown).toBe(`Hello ${testRunId}!`)
      expect(message.sequence).toBe("1")
      expect(message.authorId).toBe(userId)

      const events = await listEvents(client, workspace.id, scratchpad.id, ["message_created"])
      expect(events.length).toBe(1)
      expect((events[0].payload as { messageId: string }).messageId).toBe(message.id)
      // The events response no longer pre-serializes via serializeBigInt and relies
      // on the app-level json replacer; the bigint sequence must still cross the
      // wire as a string (a raw bigint would 500 in res.json).
      expect(events[0].sequence).toBe("1")
    })

    test("should edit message", async () => {
      const client = new TestClient()
      await loginAs(client, testEmail("edit"), "Edit Test")
      const workspace = await createWorkspace(client, `Edit WS ${testRunId}`)
      const scratchpad = await createScratchpad(client, workspace.id)
      const message = await sendMessage(client, workspace.id, scratchpad.id, "Original content")

      const updated = await updateMessage(client, workspace.id, message.id, "Updated content")

      expect(updated.contentMarkdown).toBe("Updated content")
    })

    test("should delete message", async () => {
      const client = new TestClient()
      await loginAs(client, testEmail("delete"), "Delete Test")
      const workspace = await createWorkspace(client, `Del WS ${testRunId}`)
      const scratchpad = await createScratchpad(client, workspace.id)
      const message = await sendMessage(client, workspace.id, scratchpad.id, "To be deleted")

      await deleteMessage(client, workspace.id, message.id)

      // Verify message_deleted event exists
      const events = await listEvents(client, workspace.id, scratchpad.id, ["message_deleted"])
      const deleteEvent = events.find((e) => (e.payload as { messageId: string }).messageId === message.id)
      expect(deleteEvent).toBeDefined()
    })
  })

  describe("Reactions", () => {
    test("should add reaction to message and store as shortcode", async () => {
      const client = new TestClient()
      await loginAs(client, testEmail("reaction-add"), "Reaction Add Test")
      const workspace = await createWorkspace(client, `React Add WS ${testRunId}`)
      const scratchpad = await createScratchpad(client, workspace.id)
      const message = await sendMessage(client, workspace.id, scratchpad.id, "React to this!")

      // Send raw emoji, expect shortcode in response
      const updated = await addReaction(client, workspace.id, message.id, "👍")

      expect(updated.reactions).toEqual({ ":+1:": [expect.stringMatching(/^usr_/)] })
    })
  })

  describe("Channels", () => {
    test("should reject duplicate slug in same workspace", async () => {
      const client = new TestClient()
      await loginAs(client, testEmail("channel-dup"), "Channel Dup Test")
      const workspace = await createWorkspace(client, `Chan Dup WS ${testRunId}`)

      await createChannel(client, workspace.id, `announcements-${testRunId}`)

      const { status, data } = await client.post<{ error: string }>(`/api/workspaces/${workspace.id}/streams`, {
        type: "channel",
        slug: `announcements-${testRunId}`,
      })

      expect(status).toBe(409)
      expect(data.error).toContain("already exists")
    })
  })

  describe("Error Handling", () => {
    test("should return 403 when accessing other user's workspace", async () => {
      const client1 = new TestClient()
      const client2 = new TestClient()

      await loginAs(client1, testEmail("err-403-u1"), "Error 403 User 1")
      await loginAs(client2, testEmail("err-403-u2"), "Error 403 User 2")

      const workspace = await createWorkspace(client1, `Private WS ${testRunId}`)

      const { status, data } = await client2.get<{ error: string }>(`/api/workspaces/${workspace.id}`)

      expect(status).toBe(403)
      expect(data.error).toBe("Not a user in this workspace")
    })

    test("should return 403 when accessing stream user is not member of", async () => {
      const client1 = new TestClient()
      const client2 = new TestClient()

      await loginAs(client1, testEmail("err-stream-u1"), "Error Stream User 1")
      await loginAs(client2, testEmail("err-stream-u2"), "Error Stream User 2")

      const workspace = await createWorkspace(client1, `Stream Err WS ${testRunId}`)
      const scratchpad = await createScratchpad(client1, workspace.id)

      // User2 is not a member of workspace, so they get 403 on workspace check first
      const { status, data } = await client2.get<{ error: string }>(
        `/api/workspaces/${workspace.id}/streams/${scratchpad.id}/events`
      )

      expect(status).toBe(403)
      expect(data.error).toBe("Not a user in this workspace")
    })

    test("should return 403 when editing another user's message", async () => {
      const client1 = new TestClient()
      const client2 = new TestClient()

      await loginAs(client1, testEmail("err-edit-u1"), "Error Edit User 1")
      await loginAs(client2, testEmail("err-edit-u2"), "Error Edit User 2")

      const workspace = await createWorkspace(client1, `Edit Err WS ${testRunId}`)
      const scratchpad = await createScratchpad(client1, workspace.id)
      const message = await sendMessage(client1, workspace.id, scratchpad.id, "User 1's message")

      // User 2 tries to edit user 1's message but is not a workspace user
      // so they get 403 on workspace check first
      const { status, data } = await client2.patch<{ error: string }>(
        `/api/workspaces/${workspace.id}/messages/${message.id}`,
        { content: "Trying to edit" }
      )

      expect(status).toBe(403)
      expect(data.error).toBe("Not a user in this workspace")
    })
  })

  describe("Reference audience", () => {
    test("lists destination readers who can't read a referenced stream", async () => {
      const owner = new TestClient()
      await loginAs(owner, testEmail("ref-audience-owner"), "Ref Audience Owner")
      const workspace = await createWorkspace(owner, `Ref Audience WS ${testRunId}`)
      const scratchpad = await createScratchpad(owner, workspace.id, "off")
      const lobby = await createChannel(owner, workspace.id, `ref-audience-${testRunId}`, "public")
      const reader = new TestClient()
      await loginAs(reader, testEmail("ref-audience-reader"), "Ref Audience Reader")
      const readerUser = await joinWorkspace(reader, workspace.id)

      const { status, data } = await owner.post(`/api/workspaces/${workspace.id}/messages/reference-audience`, {
        streamId: lobby.id,
        streamIds: [scratchpad.id, lobby.id],
      })

      expect({ status, data }).toEqual({
        status: 200,
        data: { audiences: [{ streamId: scratchpad.id, count: 1, sampleUserIds: [readerUser.id] }] },
      })
    })
  })
})
