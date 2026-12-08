/**
 * Real-time E2E tests using socket.io-client.
 *
 * Tests verify that:
 * 1. Socket.io authentication works with session cookies
 * 2. Room authorization is enforced
 * 3. Events are broadcast correctly to the right rooms
 */

import { describe, test, expect, beforeAll, afterAll, beforeEach, afterEach } from "bun:test"
import { io, Socket } from "socket.io-client"
import type { Pool } from "pg"
import { WORKSPACE_ROLE_SLUGS } from "@threahq/types"
import { createTestServerPool } from "../integration/setup"
import {
  TestClient,
  type Stream,
  type WorkspaceUser,
  loginAs,
  createWorkspace,
  createScratchpad,
  createChannel,
  sendMessage,
  getUserId,
  joinWorkspace,
  joinRoom,
  addStreamMember,
} from "../client"

function getBaseUrl(): string {
  return process.env.TEST_BASE_URL || "http://localhost:3001"
}

/**
 * Creates an authenticated socket connection using the same session as the HTTP client.
 */
function createSocket(client: TestClient): Socket {
  // Extract cookies from the client's internal state via a test request
  // This is a bit hacky but works for testing
  const cookies = (client as unknown as { cookies?: Map<string, string> }).cookies
  const socket = io(getBaseUrl(), {
    // Socket.io-client will use these cookies for authentication
    extraHeaders: {
      Cookie: cookies
        ? Array.from(cookies.entries())
            .map(([k, v]) => `${k}=${v}`)
            .join("; ")
        : "",
    },
    transports: ["websocket"],
    autoConnect: false,
  })
  return socket
}

/**
 * Waits for a specific event with optional timeout.
 */
function waitForEvent<T = unknown>(socket: Socket, eventName: string, timeoutMs: number = 5000): Promise<T> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      socket.off(eventName, handler)
      reject(new Error(`Timeout waiting for event: ${eventName}`))
    }, timeoutMs)

    const handler = (data: T) => {
      clearTimeout(timeout)
      socket.off(eventName, handler)
      resolve(data)
    }

    socket.on(eventName, handler)
  })
}

/**
 * Waits for socket connection with error handling.
 */
async function connectSocket(socket: Socket, timeoutMs: number = 5000): Promise<void> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      reject(new Error("Socket connection timeout"))
    }, timeoutMs)

    socket.on("connect", () => {
      clearTimeout(timeout)
      resolve()
    })

    socket.on("connect_error", (err) => {
      clearTimeout(timeout)
      reject(err)
    })

    socket.connect()
  })
}

describe("Real-time Events", () => {
  let client: TestClient
  let socket: Socket
  let workspaceId: string
  let userId: string

  beforeAll(async () => {
    client = new TestClient()
    const user = await loginAs(client, "realtime-test@example.com", "Realtime Test User")
    const workspace = await createWorkspace(client, "Realtime Test Workspace")
    workspaceId = workspace.id
    userId = await getUserId(client, workspaceId, user.id)
  })

  beforeEach(async () => {
    socket = createSocket(client)
    await connectSocket(socket)
  })

  afterEach(() => {
    if (socket) {
      socket.disconnect()
    }
  })

  describe("Room Authorization", () => {
    test("should reject joining workspace room when not member", async () => {
      // Create a second user who is not a member
      const otherClient = new TestClient()
      await loginAs(otherClient, "other-user@example.com", "Other User")
      const otherSocket = createSocket(otherClient)
      await connectSocket(otherSocket)

      try {
        const errorPromise = waitForEvent<{ message: string }>(otherSocket, "error", 2000)
        otherSocket.emit("join", `ws:${workspaceId}`)

        const error = await errorPromise
        expect(error.message).toContain("Not authorized")
      } finally {
        otherSocket.disconnect()
      }
    })
  })

  describe("Message Events", () => {
    test("should receive message:created event in stream room", async () => {
      const stream = await createScratchpad(client, workspaceId)
      await joinRoom(socket, `ws:${workspaceId}:stream:${stream.id}`)

      const eventPromise = waitForEvent<{ event: any }>(socket, "message:created")

      await sendMessage(client, workspaceId, stream.id, "Hello, real-time!")

      const event = await eventPromise

      expect(event).toMatchObject({
        workspaceId,
        streamId: stream.id,
      })
      expect(event.event).toMatchObject({
        eventType: "message_created",
        actorId: userId,
      })
      expect(event.event.payload).toMatchObject({
        contentMarkdown: "Hello, real-time!",
      })
    })
  })

  describe("Room Scoping", () => {
    test("should not receive events for streams not joined", async () => {
      const stream1 = await createScratchpad(client, workspaceId)
      const stream2 = await createScratchpad(client, workspaceId)

      // Disable companion mode for both streams to prevent companion job dispatch
      // This test is about room scoping, not companion behavior
      await client.patch(`/api/workspaces/${workspaceId}/streams/${stream1.id}/companion`, {
        companionMode: "off",
      })
      await client.patch(`/api/workspaces/${workspaceId}/streams/${stream2.id}/companion`, {
        companionMode: "off",
      })

      // Only join stream1
      await joinRoom(socket, `ws:${workspaceId}:stream:${stream1.id}`)

      // Send message to stream1 - should receive
      const event1Promise = waitForEvent<{ streamId: string; event: any }>(socket, "message:created")
      await sendMessage(client, workspaceId, stream1.id, "Message to stream 1")
      const event1 = await event1Promise
      expect(event1.streamId).toBe(stream1.id)

      // Send message to stream2 - should NOT receive (not joined)
      // To verify nothing is received, we use a short timeout
      const noEventPromise = waitForEvent(socket, "message:created", 300).catch(() => "no-event")
      await sendMessage(client, workspaceId, stream2.id, "Message to stream 2")
      const result = await noEventPromise
      expect(result).toBe("no-event")
    })

    test("should not deliver stream:activity to workspace users outside the stream", async () => {
      const privateStream = await createScratchpad(client, workspaceId, "off")
      const outsiderClient = new TestClient()
      await loginAs(outsiderClient, "workspace-outsider@example.com", "Workspace Outsider")
      await joinWorkspace(outsiderClient, workspaceId)

      const outsiderSocket = createSocket(outsiderClient)
      await connectSocket(outsiderSocket)

      try {
        await joinRoom(outsiderSocket, `ws:${workspaceId}`)

        // With stream-scoped activity events, the outsider won't receive any
        // stream:activity event at all (they're not in the stream room)
        const noActivityPromise = waitForEvent(outsiderSocket, "stream:activity", 500).catch(() => "no-event")
        const secret = "TOP SECRET stream content"

        await sendMessage(client, workspaceId, privateStream.id, secret)

        expect(await noActivityPromise).toBe("no-event")
      } finally {
        outsiderSocket.disconnect()
      }
    })

    test("should deliver stream:activity to members of private streams", async () => {
      const privateStream = await createScratchpad(client, workspaceId, "off")

      // Join the stream room (simulates useSocketEvents membership room join)
      await joinRoom(socket, `ws:${workspaceId}:stream:${privateStream.id}`)

      const activityPromise = waitForEvent<{
        workspaceId: string
        streamId: string
        authorId: string
        lastMessagePreview: { content: string }
      }>(socket, "stream:activity")

      await sendMessage(client, workspaceId, privateStream.id, "Private stream activity test")

      const activity = await activityPromise
      expect(activity).toMatchObject({
        workspaceId,
        streamId: privateStream.id,
        authorId: userId,
        lastMessagePreview: {
          content: "Private stream activity test",
        },
      })
    })
  })
})

describe("Guest delivery", () => {
  const runId = Math.random().toString(36).substring(7)
  let pool: Pool
  let owner: TestClient
  let guestClient: TestClient
  let workspaceId: string
  let publicChannel: Stream
  let openChannel: Stream
  let sharedChannel: Stream
  let ownerSocket: Socket
  let guestSocket: Socket

  const collect = <T>(socket: Socket, eventName: string): T[] => {
    const seen: T[] = []
    socket.on(eventName, (event: T) => seen.push(event))
    return seen
  }

  const sendCounted = async (listener: Socket, streamId: string) => {
    const counted = waitForEvent<{ streamId: string }>(listener, "stream:message_count")
    await sendMessage(owner, workspaceId, streamId, "count me")
    return counted
  }

  beforeAll(async () => {
    pool = createTestServerPool()
    owner = new TestClient()
    guestClient = new TestClient()
    await loginAs(owner, `guest-delivery-owner-${runId}@example.com`, "Guest Delivery Owner")
    await loginAs(guestClient, `guest-delivery-guest-${runId}@example.com`, "Guest Delivery Guest")
    workspaceId = (await createWorkspace(owner, `Guest Delivery ${runId}`)).id
    publicChannel = await createChannel(owner, workspaceId, `gd-public-${runId}`, "public")
    openChannel = await createChannel(owner, workspaceId, `gd-open-${runId}`, "public")
    sharedChannel = await createChannel(owner, workspaceId, `gd-shared-${runId}`, "private")
    await pool.query(`UPDATE streams SET visibility = 'guest_public' WHERE workspace_id = $1 AND id = $2`, [
      workspaceId,
      openChannel.id,
    ])

    const guest = await joinWorkspace(guestClient, workspaceId)
    expect((await addStreamMember(owner, workspaceId, sharedChannel.id, guest.id)).status).toBe(201)
    await pool.query(`UPDATE users SET role = $3 WHERE workspace_id = $1 AND id = $2`, [
      workspaceId,
      guest.id,
      WORKSPACE_ROLE_SLUGS.GUEST,
    ])

    ownerSocket = createSocket(owner)
    guestSocket = createSocket(guestClient)
    await Promise.all([connectSocket(ownerSocket), connectSocket(guestSocket)])
    await Promise.all([joinRoom(ownerSocket, `ws:${workspaceId}`), joinRoom(guestSocket, `ws:${workspaceId}`)])
  })

  afterAll(async () => {
    ownerSocket?.disconnect()
    guestSocket?.disconnect()
    await pool.end()
  })

  test("should deliver a guest_public channel's message count but not a public channel's when the viewer is a guest", async () => {
    const guestCounts = collect<{ streamId: string }>(guestSocket, "stream:message_count")

    const ownerControl = await sendCounted(ownerSocket, publicChannel.id)
    await sendCounted(guestSocket, openChannel.id)

    expect({ ownerControl: ownerControl.streamId, guestCounts: guestCounts.map((count) => count.streamId) }).toEqual({
      ownerControl: publicChannel.id,
      guestCounts: [openChannel.id],
    })
  })
})

describe("Guest roster", () => {
  type UpdatedEvent = { user: { id: string; name: string } }

  const runId = Math.random().toString(36).substring(7)
  let pool: Pool
  let owner: TestClient
  let guestClient: TestClient
  let coMemberClient: TestClient
  let strangerClient: TestClient
  let workspaceId: string
  let sharedChannel: Stream
  let coMember: WorkspaceUser
  let stranger: WorkspaceUser
  let ownerSocket: Socket
  let guestSocket: Socket

  const collect = <T>(socket: Socket, eventName: string): T[] => {
    const seen: T[] = []
    socket.on(eventName, (event: T) => seen.push(event))
    return seen
  }

  const rename = async (client: TestClient, name: string) => {
    expect((await client.patch(`/api/workspaces/${workspaceId}/profile`, { name })).status).toBe(200)
  }

  // The stranger goes first: a socket delivers in order, so once a listener has heard the co-member's
  // update, an earlier update for the stranger that was meant for it would already have arrived.
  const renameStrangerThenCoMember = async (tag: string, laterListeners: Socket[]) => {
    const strangerHeard = waitForEvent(ownerSocket, "workspace_user:updated")
    await rename(strangerClient, `Stranger ${tag}`)
    await strangerHeard

    const coMemberHeard = Promise.all(laterListeners.map((socket) => waitForEvent(socket, "workspace_user:updated")))
    await rename(coMemberClient, `Co-member ${tag}`)
    await coMemberHeard
  }

  const peopleIdsOf = async (client: TestClient) => {
    const { data } = await client.get<{ users: Array<{ id: string }> }>(`/api/workspaces/${workspaceId}/users`)
    return data.users.map((user) => user.id)
  }

  beforeAll(async () => {
    pool = createTestServerPool()
    owner = new TestClient()
    guestClient = new TestClient()
    coMemberClient = new TestClient()
    strangerClient = new TestClient()
    await loginAs(owner, `guest-roster-owner-${runId}@example.com`, "Guest Roster Owner")
    await loginAs(guestClient, `guest-roster-guest-${runId}@example.com`, "Guest Roster Guest")
    await loginAs(coMemberClient, `guest-roster-comember-${runId}@example.com`, "Guest Roster Co-member")
    await loginAs(strangerClient, `guest-roster-stranger-${runId}@example.com`, "Guest Roster Stranger")
    workspaceId = (await createWorkspace(owner, `Guest Roster ${runId}`)).id
    sharedChannel = await createChannel(owner, workspaceId, `gr-shared-${runId}`, "private")

    const guest = await joinWorkspace(guestClient, workspaceId)
    coMember = await joinWorkspace(coMemberClient, workspaceId)
    stranger = await joinWorkspace(strangerClient, workspaceId)
    expect((await addStreamMember(owner, workspaceId, sharedChannel.id, guest.id)).status).toBe(201)
    expect((await addStreamMember(owner, workspaceId, sharedChannel.id, coMember.id)).status).toBe(201)
    await pool.query(`UPDATE users SET role = $3 WHERE workspace_id = $1 AND id = $2`, [
      workspaceId,
      guest.id,
      WORKSPACE_ROLE_SLUGS.GUEST,
    ])

    ownerSocket = createSocket(owner)
    guestSocket = createSocket(guestClient)
    await Promise.all([connectSocket(ownerSocket), connectSocket(guestSocket)])
    await Promise.all([joinRoom(ownerSocket, `ws:${workspaceId}`), joinRoom(guestSocket, `ws:${workspaceId}`)])
  })

  afterAll(async () => {
    ownerSocket?.disconnect()
    guestSocket?.disconnect()
    await pool.end()
  })

  test("should deliver a co-member's profile update but not a stranger's when the viewer is a guest", async () => {
    const guestUpdates = collect<UpdatedEvent>(guestSocket, "workspace_user:updated")
    const ownerUpdates = collect<UpdatedEvent>(ownerSocket, "workspace_user:updated")

    await renameStrangerThenCoMember("live", [ownerSocket, guestSocket])

    const named = ({ user }: UpdatedEvent) => ({ id: user.id, name: user.name })
    expect({ owner: ownerUpdates.map(named), guest: guestUpdates.map(named) }).toEqual({
      owner: [
        { id: stranger.id, name: "Stranger live" },
        { id: coMember.id, name: "Co-member live" },
      ],
      guest: [{ id: coMember.id, name: "Co-member live" }],
    })
  })

  test("should list a stranger in a guest's people once the stranger joins a stream the guest reads", async () => {
    const before = await peopleIdsOf(guestClient)

    expect((await addStreamMember(owner, workspaceId, sharedChannel.id, stranger.id)).status).toBe(201)
    const after = await peopleIdsOf(guestClient)

    expect({ before: before.includes(stranger.id), after: after.includes(stranger.id) }).toEqual({
      before: false,
      after: true,
    })
  })
})
