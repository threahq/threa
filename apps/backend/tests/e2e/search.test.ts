/**
 * E2E tests for search functionality.
 *
 * Run with: bun test --preload ./tests/setup.ts tests/e2e/search.test.ts
 */

import { describe, test, expect } from "bun:test"
import {
  TestClient,
  loginAs,
  createWorkspace,
  createScratchpad,
  createChannel,
  sendMessage,
  sendDmMessage,
  createThread,
  search,
  joinWorkspace,
  joinStream,
  addStreamMember,
  archiveStream,
} from "../client"

const testRunId = Math.random().toString(36).substring(7)
const testEmail = (name: string) => `${name}-search-${testRunId}@test.com`

describe("Search E2E Tests", () => {
  describe("Basic Search", () => {
    test("should find messages by keyword", async () => {
      const client = new TestClient()
      await loginAs(client, testEmail("keyword"), "Keyword Test")
      const workspace = await createWorkspace(client, `Search WS ${testRunId}`)
      const scratchpad = await createScratchpad(client, workspace.id, "off")

      // Send messages with distinct content
      const uniqueWord = `unicorn${testRunId}`
      await sendMessage(client, workspace.id, scratchpad.id, `I saw a ${uniqueWord} yesterday`)
      await sendMessage(client, workspace.id, scratchpad.id, "Regular message without the word")

      const results = await search(client, workspace.id, { query: uniqueWord })

      expect(results.length).toBe(1)
      expect(results[0].content).toContain(uniqueWord)
    })
  })

  describe("Permission Filtering", () => {
    test("should only return messages from accessible streams", async () => {
      // User A creates workspace and channel
      const clientA = new TestClient()
      const userA = await loginAs(clientA, testEmail("userA"), "User A")
      const workspace = await createWorkspace(clientA, `Perm WS ${testRunId}`)
      const privateChannel = await createChannel(clientA, workspace.id, `private-${testRunId}`, "private")

      const keyword = `secret${testRunId}`
      await sendMessage(clientA, workspace.id, privateChannel.id, `A ${keyword} message`)

      // User B joins workspace but NOT the private channel
      const clientB = new TestClient()
      await loginAs(clientB, testEmail("userB"), "User B")
      await joinWorkspace(clientB, workspace.id)

      // User B searches - should not find User A's message in private channel
      const resultsB = await search(clientB, workspace.id, { query: keyword })
      expect(resultsB.length).toBe(0)

      // User A searches - should find their own message
      const resultsA = await search(clientA, workspace.id, { query: keyword })
      expect(resultsA.length).toBe(1)
    })

    test("should return messages from public channels without membership", async () => {
      // User A creates workspace with public channel
      const clientA = new TestClient()
      await loginAs(clientA, testEmail("pubA"), "Pub User A")
      const workspace = await createWorkspace(clientA, `PubChan WS ${testRunId}`)
      const publicChannel = await createChannel(clientA, workspace.id, `public-${testRunId}`, "public")

      const keyword = `public${testRunId}`
      await sendMessage(clientA, workspace.id, publicChannel.id, `A ${keyword} announcement`)

      // User B joins workspace (but not the channel specifically)
      const clientB = new TestClient()
      await loginAs(clientB, testEmail("pubB"), "Pub User B")
      await joinWorkspace(clientB, workspace.id)

      // User B should find the message since channel is public
      const resultsB = await search(clientB, workspace.id, { query: keyword })
      expect(resultsB.length).toBe(1)
    })
  })

  describe("Filter Operators", () => {
    test("should scope search to the DM when in contains a user id", async () => {
      const clientA = new TestClient()
      await loginAs(clientA, testEmail("indmA"), "InDm User A")
      const workspace = await createWorkspace(clientA, `InDm WS ${testRunId}`)
      const scratchpad = await createScratchpad(clientA, workspace.id, "off")

      const clientB = new TestClient()
      await loginAs(clientB, testEmail("indmB"), "InDm User B")
      const memberB = await joinWorkspace(clientB, workspace.id)

      const keyword = `wyvern${testRunId}`
      const dmMessage = await sendDmMessage(clientA, workspace.id, memberB.id, `DM ${keyword}`)
      await sendMessage(clientA, workspace.id, scratchpad.id, `Scratchpad ${keyword}`)

      const results = await search(clientA, workspace.id, { query: keyword, in: [memberB.id] })

      expect(results.length).toBe(1)
      expect(results[0]).toMatchObject({ id: dmMessage.id, streamId: dmMessage.streamId })
    })

    test("should include thread replies when in filters by stream", async () => {
      const client = new TestClient()
      await loginAs(client, testEmail("inthread"), "InThread Test")
      const workspace = await createWorkspace(client, `InThread WS ${testRunId}`)
      const channel = await createChannel(client, workspace.id, `inthread-${testRunId}`, "private")
      const otherChannel = await createChannel(client, workspace.id, `inother-${testRunId}`, "private")

      const keyword = `basilisk${testRunId}`
      const rootMessage = await sendMessage(client, workspace.id, channel.id, `Root ${keyword}`)
      const thread = await createThread(client, workspace.id, channel.id, rootMessage.id)
      await sendMessage(client, workspace.id, thread.id, `Thread reply ${keyword}`)
      await sendMessage(client, workspace.id, otherChannel.id, `Other ${keyword}`)

      const results = await search(client, workspace.id, { query: keyword, in: [channel.id] })

      const streamIds = results.map((r) => r.streamId).sort()
      expect(streamIds).toEqual([channel.id, thread.id].sort())
    })

    test("should include thread replies in with-filtered shared streams", async () => {
      const clientA = new TestClient()
      await loginAs(clientA, testEmail("withThreadA"), "WithThread User A")
      const workspace = await createWorkspace(clientA, `WithThread WS ${testRunId}`)
      const channel = await createChannel(clientA, workspace.id, `withthread-${testRunId}`, "private")

      const clientB = new TestClient()
      await loginAs(clientB, testEmail("withThreadB"), "WithThread User B")
      const memberB = await joinWorkspace(clientB, workspace.id)
      expect((await addStreamMember(clientA, workspace.id, channel.id, memberB.id)).status).toBe(201)

      const keyword = `chimera${testRunId}`
      const rootMessage = await sendMessage(clientA, workspace.id, channel.id, `Root ${keyword}`)
      const thread = await createThread(clientA, workspace.id, channel.id, rootMessage.id)
      await sendMessage(clientA, workspace.id, thread.id, `Thread reply ${keyword}`)

      const results = await search(clientA, workspace.id, { query: keyword, with: [memberB.id] })

      const streamIds = results.map((r) => r.streamId).sort()
      expect(streamIds).toEqual([channel.id, thread.id].sort())
    })
  })

  describe("Archive Status Filtering", () => {
    test("should exclude archived stream messages by default", async () => {
      const client = new TestClient()
      await loginAs(client, testEmail("archdef"), "Archive Default Test")
      const workspace = await createWorkspace(client, `ArchDef WS ${testRunId}`)
      const scratchpad = await createScratchpad(client, workspace.id, "off")

      const keyword = `wyvern${testRunId}`
      await sendMessage(client, workspace.id, scratchpad.id, `Message in ${keyword}`)

      // Archive the stream
      await archiveStream(client, workspace.id, scratchpad.id)

      // Default search (no status filter) should NOT find the message
      const results = await search(client, workspace.id, { query: keyword })

      expect(results.length).toBe(0)
    })

    test("should reject sending message to archived stream with 403", async () => {
      const client = new TestClient()
      await loginAs(client, testEmail("archmsg"), "Archive Message Test")
      const workspace = await createWorkspace(client, `ArchMsg WS ${testRunId}`)
      const scratchpad = await createScratchpad(client, workspace.id, "off")

      // Archive the stream
      await archiveStream(client, workspace.id, scratchpad.id)

      // Attempt to send a message - should get 403
      const { status, data } = await client.post(`/api/workspaces/${workspace.id}/messages`, {
        streamId: scratchpad.id,
        content: "This should fail",
      })

      expect(status).toBe(403)
      expect(data).toHaveProperty("error")
    })

    test("should reject unarchive by non-creator with 403", async () => {
      // Creator creates and archives a public channel
      const creator = new TestClient()
      await loginAs(creator, testEmail("archcreator"), "Archive Creator")
      const workspace = await createWorkspace(creator, `ArchCreator WS ${testRunId}`)
      const channel = await createChannel(creator, workspace.id, `archtest-${testRunId}`, "public")
      await archiveStream(creator, workspace.id, channel.id)

      // Different user joins the workspace and the channel
      const other = new TestClient()
      await loginAs(other, testEmail("archother"), "Archive Other")
      await joinWorkspace(other, workspace.id)
      await joinStream(other, workspace.id, channel.id)

      // Other user attempts to unarchive - should get 403 (not the creator)
      const { status, data } = await other.post(`/api/workspaces/${workspace.id}/streams/${channel.id}/unarchive`)

      expect(status).toBe(403)
      expect(data).toHaveProperty("error")
    })
  })
})
