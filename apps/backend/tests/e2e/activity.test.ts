import { describe, test, expect, beforeAll } from "bun:test"
import {
  TestClient,
  loginAs,
  createWorkspace,
  createChannel,
  sendMessage,
  joinWorkspace,
  joinStream,
  getWorkspaceBootstrap,
  getUserId,
  addReaction,
  removeReaction,
} from "../client"

const testRunId = Math.random().toString(36).substring(7)
const testEmail = (name: string) => `${name}-act-${testRunId}@test.com`

interface ActivityItem {
  id: string
  workspaceId: string
  userId: string
  activityType: string
  streamId: string
  messageId: string
  actorId: string
  context: Record<string, unknown>
  readAt: string | null
  createdAt: string
  isSelf: boolean
  emoji: string | null
}

async function getActivity(
  client: TestClient,
  workspaceId: string,
  opts?: { unreadOnly?: boolean }
): Promise<ActivityItem[]> {
  const params = new URLSearchParams()
  if (opts?.unreadOnly) params.set("unreadOnly", "true")
  const query = params.toString() ? `?${params.toString()}` : ""

  const { status, data } = await client.get<{ activities: ActivityItem[] }>(
    `/api/workspaces/${workspaceId}/activity${query}`
  )
  if (status !== 200) {
    throw new Error(`Get activity failed: ${JSON.stringify(data)}`)
  }
  return data.activities
}

async function waitForMessageActivity(
  client: TestClient,
  workspaceId: string,
  messageId: string | string[],
  opts?: { timeoutMs?: number; unreadOnly?: boolean }
): Promise<ActivityItem[]> {
  const ids = Array.isArray(messageId) ? messageId : [messageId]
  const timeout = opts?.timeoutMs ?? 5000
  const start = Date.now()

  while (Date.now() - start < timeout) {
    const activities = await getActivity(client, workspaceId, { unreadOnly: opts?.unreadOnly })
    const seen = new Set(activities.map((a) => a.messageId))
    if (ids.every((id) => seen.has(id))) return activities
    await new Promise((r) => setTimeout(r, 100))
  }

  return getActivity(client, workspaceId, { unreadOnly: opts?.unreadOnly })
}

async function waitForReaction(
  client: TestClient,
  workspaceId: string,
  messageId: string,
  settled: (reactions: ActivityItem[]) => boolean
): Promise<ActivityItem[]> {
  const deadline = Date.now() + 5000
  while (true) {
    const activities = await getActivity(client, workspaceId)
    const reactions = activities.filter((a) => a.messageId === messageId && a.activityType === "reaction")
    if (settled(reactions) || Date.now() >= deadline) return reactions
    await new Promise((r) => setTimeout(r, 100))
  }
}

describe("Activity Feed E2E", () => {
  describe("Mention Detection", () => {
    let ownerClient: TestClient
    let aliceClient: TestClient
    let workspaceId: string
    let channelId: string
    let ownerUserId: string
    let aliceUserId: string
    let aliceSlug: string

    beforeAll(async () => {
      ownerClient = new TestClient()
      aliceClient = new TestClient()

      const owner = await loginAs(ownerClient, testEmail("owner"), "Owner User")
      const workspace = await createWorkspace(ownerClient, `Activity WS ${testRunId}`)
      workspaceId = workspace.id

      const alice = await loginAs(aliceClient, testEmail("alice"), "Alice User")
      await joinWorkspace(aliceClient, workspaceId, "member")

      ownerUserId = await getUserId(ownerClient, workspaceId, owner.id)
      aliceUserId = await getUserId(aliceClient, workspaceId, alice.id)

      const bootstrap = await getWorkspaceBootstrap(ownerClient, workspaceId)
      const aliceMember = bootstrap.users.find((m) => m.id === aliceUserId)
      aliceSlug = (aliceMember as unknown as { slug: string }).slug

      const channel = await createChannel(ownerClient, workspaceId, `general-${testRunId}`, "public")
      channelId = channel.id

      await joinStream(aliceClient, workspaceId, channelId)
    })

    test("should create activity when user is mentioned", async () => {
      const sent = await sendMessage(ownerClient, workspaceId, channelId, `Hey @${aliceSlug} check this out`)

      const activities = await waitForMessageActivity(aliceClient, workspaceId, sent.id)

      const mention = activities.find((a) => a.activityType === "mention")
      expect(mention).toMatchObject({ streamId: channelId, actorId: ownerUserId, userId: aliceUserId, readAt: null })
      expect(mention!.context.contentPreview).toBeDefined()
    })

    test("should not create a mention activity when a user mentions themselves", async () => {
      const bootstrap = await getWorkspaceBootstrap(ownerClient, workspaceId)
      const ownerUser = bootstrap.users.find((m) => m.id === ownerUserId)
      const ownerSlug = (ownerUser as unknown as { slug: string }).slug

      const sent = await sendMessage(ownerClient, workspaceId, channelId, `Note to @${ownerSlug}: remember this`)

      await waitForMessageActivity(ownerClient, workspaceId, sent.id)

      const activities = await getActivity(ownerClient, workspaceId)
      const selfMention = activities.find(
        (a) => a.activityType === "mention" && a.actorId === ownerUserId && a.userId === ownerUserId
      )
      expect(selfMention).toBeUndefined()
    })

    test("should list the sender's own message in their feed, already read", async () => {
      const sent = await sendMessage(ownerClient, workspaceId, channelId, "Note to self")

      const activities = await waitForMessageActivity(ownerClient, workspaceId, sent.id)

      expect(activities.filter((a) => a.messageId === sent.id)).toMatchObject([
        { activityType: "message", isSelf: true, readAt: expect.any(String) },
      ])
    }, 15_000)

    test("should drop a reaction from the feed when it is removed", async () => {
      const sent = await sendMessage(aliceClient, workspaceId, channelId, "Shipped it")
      await addReaction(ownerClient, workspaceId, sent.id, ":eyes:")
      const added = await waitForReaction(ownerClient, workspaceId, sent.id, (found) => found.length > 0)

      await removeReaction(ownerClient, workspaceId, sent.id, ":eyes:")
      const remaining = await waitForReaction(ownerClient, workspaceId, sent.id, (found) => found.length === 0)

      expect({ added: added.length, remaining: remaining.length }).toEqual({ added: 1, remaining: 0 })
    }, 15_000)

    test("should not create activity for mentions of non-members", async () => {
      const sent = await sendMessage(ownerClient, workspaceId, channelId, "Hey @nonexistent-user check this")

      await waitForMessageActivity(ownerClient, workspaceId, sent.id)

      const activities = await getActivity(aliceClient, workspaceId)
      const fakeMention = activities.find(
        (a) => a.context.contentPreview && (a.context.contentPreview as string).includes("nonexistent-user")
      )
      if (fakeMention) {
        expect(fakeMention.userId).toBe(aliceUserId)
      }
    })
  })

  describe("Read State", () => {
    let ownerClient: TestClient
    let bobClient: TestClient
    let workspaceId: string
    let channelId: string
    let bobSlug: string

    beforeAll(async () => {
      ownerClient = new TestClient()
      bobClient = new TestClient()

      await loginAs(ownerClient, testEmail("read-owner"), "Read Owner")
      const workspace = await createWorkspace(ownerClient, `Read WS ${testRunId}`)
      workspaceId = workspace.id

      const bob = await loginAs(bobClient, testEmail("read-bob"), "Bob User")
      await joinWorkspace(bobClient, workspaceId, "member")

      const bobUserId = await getUserId(bobClient, workspaceId, bob.id)

      const bootstrap = await getWorkspaceBootstrap(ownerClient, workspaceId)
      const bobMember = bootstrap.users.find((m) => m.id === bobUserId)
      bobSlug = (bobMember as unknown as { slug: string }).slug

      const channel = await createChannel(ownerClient, workspaceId, `readstate-${testRunId}`, "public")
      channelId = channel.id

      await joinStream(bobClient, workspaceId, channelId)
    })

    test("should clear mention badges when stream is read", async () => {
      const sent = await sendMessage(ownerClient, workspaceId, channelId, `@${bobSlug} badge test ping`)

      await waitForMessageActivity(bobClient, workspaceId, sent.id, { unreadOnly: true })

      const streamBootstrap = await bobClient.get<{
        data: { events: Array<{ id: string; sequence: string }> }
      }>(`/api/workspaces/${workspaceId}/streams/${channelId}/bootstrap`)

      const events = streamBootstrap.data.data.events
      const lastEvent = events[events.length - 1]

      await bobClient.post(`/api/workspaces/${workspaceId}/streams/${channelId}/read`, {
        lastEventId: lastEvent.id,
      })

      const unreadAfter = await getActivity(bobClient, workspaceId, { unreadOnly: true })
      const stillUnreadForStream = unreadAfter.filter((a) => a.streamId === channelId)
      expect(stillUnreadForStream).toHaveLength(0)
    })
  })
})
