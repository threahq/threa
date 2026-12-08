import { beforeAll, describe, expect, test } from "bun:test"
import {
  TestClient,
  loginAs,
  createWorkspace,
  createChannel,
  createThread,
  sendMessage,
  getStream,
  getBootstrap,
  joinWorkspace,
  getUserId,
  updateStream,
  addStreamMember,
  removeStreamMember,
} from "../client"

const testRunId = Math.random().toString(36).substring(7)
const testEmail = (name: string) => `${name}-${testRunId}@test.com`

describe("Stream Settings E2E", () => {
  describe("Member Add", () => {
    let ownerClient: TestClient
    let memberClient: TestClient
    let workspaceId: string
    let memberUserId: string

    beforeAll(async () => {
      ownerClient = new TestClient()
      memberClient = new TestClient()

      await loginAs(ownerClient, testEmail("add-owner"), "Add Owner")
      const workspace = await createWorkspace(ownerClient, `Add Member WS ${testRunId}`)
      workspaceId = workspace.id

      const memberUser = await loginAs(memberClient, testEmail("add-member"), "Add Member")
      await joinWorkspace(memberClient, workspaceId, "member")
      memberUserId = await getUserId(memberClient, workspaceId, memberUser.id)
    })

    test("should cascade thread member add to root channel", async () => {
      const channel = await createChannel(ownerClient, workspaceId, `cascade-add-${testRunId}`)
      const message = await sendMessage(ownerClient, workspaceId, channel.id, "Thread parent")
      const thread = await createThread(ownerClient, workspaceId, channel.id, message.id)

      // Add member to thread — should auto-add to root channel
      const { status } = await addStreamMember(ownerClient, workspaceId, thread.id, memberUserId)
      expect(status).toBe(201)

      // Verify member also in root channel bootstrap
      const channelBootstrap = await getBootstrap(memberClient, workspaceId, channel.id)
      const channelMemberIds = channelBootstrap.members.map((m: { memberId: string }) => m.memberId)
      expect(channelMemberIds).toContain(memberUserId)
    })
  })

  describe("Member Remove", () => {
    let ownerClient: TestClient
    let adminClient: TestClient
    let memberClient: TestClient
    let workspaceId: string
    let ownerUserId: string
    let adminUserId: string
    let memberUserId: string

    beforeAll(async () => {
      ownerClient = new TestClient()
      adminClient = new TestClient()
      memberClient = new TestClient()

      const ownerUser = await loginAs(ownerClient, testEmail("rm-owner"), "Remove Owner")
      const workspace = await createWorkspace(ownerClient, `Remove Member WS ${testRunId}`)
      workspaceId = workspace.id
      ownerUserId = await getUserId(ownerClient, workspaceId, ownerUser.id)

      const adminUser = await loginAs(adminClient, testEmail("rm-admin"), "Remove Admin")
      await joinWorkspace(adminClient, workspaceId, "admin")
      adminUserId = await getUserId(adminClient, workspaceId, adminUser.id)

      const memberUser = await loginAs(memberClient, testEmail("rm-member"), "Remove Member")
      await joinWorkspace(memberClient, workspaceId, "member")
      memberUserId = await getUserId(memberClient, workspaceId, memberUser.id)
    })

    test("should cascade removal to descendant threads", async () => {
      const channel = await createChannel(ownerClient, workspaceId, `rm-cascade-${testRunId}`, "private")

      const addResult = await addStreamMember(ownerClient, workspaceId, channel.id, memberUserId)
      expect(addResult.status).toBe(201)

      const message = await sendMessage(ownerClient, workspaceId, channel.id, "Thread parent for cascade")
      const thread = await createThread(ownerClient, workspaceId, channel.id, message.id)

      const addThreadResult = await addStreamMember(ownerClient, workspaceId, thread.id, memberUserId)
      expect(addThreadResult.status).toBe(201)

      // Remove member from channel — should cascade to thread
      const { status } = await removeStreamMember(ownerClient, workspaceId, channel.id, memberUserId)
      expect(status).toBe(204)

      // Member can no longer access thread either
      const { status: threadStatus } = await memberClient.get(
        `/api/workspaces/${workspaceId}/streams/${thread.id}/bootstrap`
      )
      expect(threadStatus).toBe(404)
    })

    test("should reject removal by regular member", async () => {
      const channel = await createChannel(ownerClient, workspaceId, `rm-noauth-${testRunId}`, "private")
      await addStreamMember(ownerClient, workspaceId, channel.id, memberUserId)
      await addStreamMember(ownerClient, workspaceId, channel.id, adminUserId)

      const { status, data } = await removeStreamMember(memberClient, workspaceId, channel.id, adminUserId)

      expect(status).toBe(403)
      const body = data as { error: string }
      expect(body.error).toContain("Insufficient permissions")
    })

    test("should reject removing the only member", async () => {
      const channel = await createChannel(ownerClient, workspaceId, `rm-last-${testRunId}`, "private")

      const { status, data } = await removeStreamMember(ownerClient, workspaceId, channel.id, ownerUserId)

      expect(status).toBe(400)
      const body = data as { error: string }
      expect(body.error).toContain("only member")
    })
  })

  describe("Visibility Update", () => {
    test("should set a top-level doc's visibility and refuse one on a hosted doc", async () => {
      const client = new TestClient()
      await loginAs(client, testEmail("vis-doc-owner"), "Visibility Doc Owner")
      const workspace = await createWorkspace(client, `Visibility Doc WS ${testRunId}`)
      const channel = await createChannel(client, workspace.id, `vis-doc-ch-${testRunId}`, "private")
      const streamsPath = `/api/workspaces/${workspace.id}/streams`

      const topLevel = await client.post<{ stream: { id: string; visibility: string } }>(streamsPath, {
        type: "doc",
        visibility: "public",
      })
      const hosted = await client.post<{ stream: { id: string } }>(streamsPath, {
        type: "doc",
        parentStreamId: channel.id,
      })
      const hostedWithVisibility = await client.post(streamsPath, {
        type: "doc",
        parentStreamId: channel.id,
        visibility: "public",
      })
      const narrowed = await updateStream(client, workspace.id, topLevel.data.stream.id, { visibility: "private" })
      const hostedUpdate = await updateStream(client, workspace.id, hosted.data.stream.id, { visibility: "public" })

      expect({
        created: { status: topLevel.status, visibility: topLevel.data.stream.visibility },
        hostedWithVisibility: hostedWithVisibility.status,
        narrowed: {
          status: narrowed.status,
          visibility: (await getStream(client, workspace.id, topLevel.data.stream.id)).visibility,
        },
        hostedUpdate: hostedUpdate.status,
      }).toEqual({
        created: { status: 201, visibility: "public" },
        hostedWithVisibility: 400,
        narrowed: { status: 200, visibility: "private" },
        hostedUpdate: 400,
      })
    })
  })
})
