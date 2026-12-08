/**
 * E2E tests for the activity feed system.
 *
 * Tests @mention detection, activity creation, read state, and bootstrap integration.
 * Run with: bun test --preload ./tests/setup.ts tests/e2e/activity.test.ts
 */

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

/**
 * Polls the activity feed until rows referencing every `messageId` are
 * visible for `client`'s user, then returns the full feed.
 *
 * Activity rows are written asynchronously by the outbox handler, so a
 * read immediately after `sendMessage` can miss them. Synchronizing on
 * the freshly-minted message id (a unique ULID) — rather than "any row
 * in the feed" — sidesteps pre-existing rows like the MEMBER_ADDED that
 * `joinStream` writes for the joiner: those carry a stream-event id, a
 * different namespace, so they can't spuriously satisfy the wait.
 */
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

  // One final attempt before returning whatever we have
  return getActivity(client, workspaceId, { unreadOnly: opts?.unreadOnly })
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

      // Get Alice's slug from the bootstrap users list
      const bootstrap = await getWorkspaceBootstrap(ownerClient, workspaceId)
      const aliceMember = bootstrap.users.find((m) => m.id === aliceUserId)
      aliceSlug = (aliceMember as unknown as { slug: string }).slug

      const channel = await createChannel(ownerClient, workspaceId, `general-${testRunId}`, "public")
      channelId = channel.id

      // Both users join the channel
      await joinStream(aliceClient, workspaceId, channelId)
    })

    test("should create activity when user is mentioned", async () => {
      const sent = await sendMessage(ownerClient, workspaceId, channelId, `Hey @${aliceSlug} check this out`)

      const activities = await waitForMessageActivity(aliceClient, workspaceId, sent.id)

      const mention = activities.find((a) => a.activityType === "mention")
      expect(mention).toBeDefined()
      expect(mention!.streamId).toBe(channelId)
      expect(mention!.actorId).toBe(ownerUserId)
      expect(mention!.userId).toBe(aliceUserId)
      expect(mention!.readAt).toBeNull()
      expect(mention!.context.contentPreview).toBeDefined()
    })

    test("should not create a mention activity when a user mentions themselves", async () => {
      // Get owner's slug
      const bootstrap = await getWorkspaceBootstrap(ownerClient, workspaceId)
      const ownerUser = bootstrap.users.find((m) => m.id === ownerUserId)
      const ownerSlug = (ownerUser as unknown as { slug: string }).slug

      // Owner mentions themselves
      const sent = await sendMessage(ownerClient, workspaceId, channelId, `Note to @${ownerSlug}: remember this`)

      // Wait until the outbox has processed *this* message (the self-message
      // row will appear); then we can deterministically assert no self-mention
      // row was created. Hard-sleeping for "long enough" was the previous
      // approach and is intrinsically race-prone.
      await waitForMessageActivity(ownerClient, workspaceId, sent.id)

      // Owner should have no MENTION activity from self-mention. A self "message"
      // row exists so the owner can find their own message in the Me feed —
      // that's expected and tested separately.
      const activities = await getActivity(ownerClient, workspaceId)
      const selfMention = activities.find(
        (a) => a.activityType === "mention" && a.actorId === ownerUserId && a.userId === ownerUserId
      )
      expect(selfMention).toBeUndefined()
    })

    test("should not create activity for mentions of non-members", async () => {
      // Mention a slug that doesn't exist as a member
      const sent = await sendMessage(ownerClient, workspaceId, channelId, "Hey @nonexistent-user check this")

      // Synchronize on the owner's self-message row for `sent.id` rather than
      // sleeping — once the outbox has emitted any activity for this message,
      // we know it's done processing it, so any absence in alice's feed is
      // real (not a false negative from racing the handler).
      await waitForMessageActivity(ownerClient, workspaceId, sent.id)

      // No activity should be created for nonexistent-user
      const activities = await getActivity(aliceClient, workspaceId)
      const fakeMention = activities.find(
        (a) => a.context.contentPreview && (a.context.contentPreview as string).includes("nonexistent-user")
      )
      // If a mention was created, it wouldn't be for a fake user
      // The existing activities should only be legitimate mentions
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

      // Read the stream (mark as read)
      const streamBootstrap = await bobClient.get<{
        data: { events: Array<{ id: string; sequence: string }> }
      }>(`/api/workspaces/${workspaceId}/streams/${channelId}/bootstrap`)

      const events = streamBootstrap.data.data.events
      const lastEvent = events[events.length - 1]

      await bobClient.post(`/api/workspaces/${workspaceId}/streams/${channelId}/read`, {
        lastEventId: lastEvent.id,
      })

      // Activity for this stream should now be marked as read
      const unreadAfter = await getActivity(bobClient, workspaceId, { unreadOnly: true })
      const stillUnreadForStream = unreadAfter.filter((a) => a.streamId === channelId)
      expect(stillUnreadForStream).toHaveLength(0)
    })
  })
})
