import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { io, type Socket } from "socket.io-client"
import { streamConnectionId } from "@threahq/backend-common"
import type { StreamConnectionSnapshot } from "@threahq/types"
import {
  TestClient,
  createChannel,
  createWorkspace,
  getBaseUrl,
  joinRoom,
  joinWorkspace,
  loginAs,
  type Stream,
} from "../client"

const testRunId = Math.random().toString(36).substring(7)

async function connectedSocket(client: TestClient): Promise<Socket> {
  const cookies = (client as unknown as { cookies: Map<string, string> }).cookies
  const socket = io(getBaseUrl(), {
    extraHeaders: { Cookie: [...cookies].map(([name, value]) => `${name}=${value}`).join("; ") },
    transports: ["websocket"],
    autoConnect: false,
  })
  await new Promise<void>((resolve, reject) => {
    socket.once("connect", () => resolve())
    socket.once("connect_error", reject)
    socket.connect()
  })
  return socket
}

function nextEvent<T>(socket: Socket, name: string, matches: (payload: T) => boolean): Promise<T> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      socket.off(name, handler)
      reject(new Error(`Timed out waiting for ${name}`))
    }, 5000)
    const handler = (payload: T) => {
      if (!matches(payload)) return
      clearTimeout(timeout)
      socket.off(name, handler)
      resolve(payload)
    }
    socket.on(name, handler)
  })
}

describe("Stream connections E2E", () => {
  let owner: TestClient
  let member: TestClient
  let workspaceId: string
  let channel: Stream
  const sockets: Socket[] = []

  beforeAll(async () => {
    owner = new TestClient()
    member = new TestClient()
    await loginAs(owner, `strconn-owner-${testRunId}@test.com`, "Connect Owner")
    workspaceId = (await createWorkspace(owner, `Connect WS ${testRunId}`)).id
    channel = await createChannel(owner, workspaceId, `connect-${testRunId}`)
    await loginAs(member, `strconn-member-${testRunId}@test.com`, "Connect Member")
    await joinWorkspace(member, workspaceId, "member")
  })

  afterAll(() => {
    for (const socket of sockets) socket.disconnect()
  })

  function invitedSnapshot(hostStreamId: string): StreamConnectionSnapshot {
    return {
      id: streamConnectionId(),
      revision: 1,
      state: "invited",
      hostWorkspaceId: workspaceId,
      hostWorkspaceName: `Connect WS ${testRunId}`,
      hostRegion: "local",
      hostStreamId,
      invitedBy: "usr_inviter",
      partnerWorkspaceId: null,
      partnerWorkspaceName: null,
      partnerRegion: null,
      partnerVisibility: null,
      acceptedBy: null,
      peerWorkspaceIds: [],
      expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
      hostWorkspaceIconKey: null,
      partnerWorkspaceIconKey: null,
    }
  }

  test("should refuse every share action to a workspace member who isn't an admin", async () => {
    const base = `/api/workspaces/${workspaceId}`
    const responses = await Promise.all([
      member.get(`${base}/streams/${channel.id}/connections`),
      member.post(`${base}/streams/${channel.id}/connection-invites`, {}),
      member.post(`${base}/stream-connections/${streamConnectionId()}/revoke`, {}),
      member.post(`${base}/stream-connections/accept`, { token: "tok", visibility: "private" }),
      member.get(`${base}/stream-connections/can-accept`),
    ])

    expect(responses.map((r) => r.status)).toEqual([403, 403, 403, 403, 403])
  })

  test("should accept a valid snapshot, ignore unknown keys, and reject a malformed one on the internal sync endpoint", async () => {
    const snapshot = invitedSnapshot(channel.id)

    const [valid, newerControlPlane, malformed] = await Promise.all([
      owner.internalRequest("POST", "/internal/stream-connections", snapshot),
      owner.internalRequest("POST", "/internal/stream-connections", {
        ...snapshot,
        id: streamConnectionId(),
        fieldFromNewerControlPlane: true,
      }),
      owner.internalRequest("POST", "/internal/stream-connections", { ...snapshot, revision: "one" }),
    ])

    expect({ valid: valid.status, newerControlPlane: newerControlPlane.status, malformed: malformed.status }).toEqual({
      valid: 204,
      newerControlPlane: 204,
      malformed: 400,
    })
  })

  test("should send a private channel's link changes only to its admin members, not to every admin", async () => {
    const outsiderAdmin = new TestClient()
    await loginAs(outsiderAdmin, `strconn-outsider-${testRunId}@test.com`, "Connect Outsider")
    await joinWorkspace(outsiderAdmin, workspaceId, "admin")
    const privateChannel = await createChannel(owner, workspaceId, `connect-private-${testRunId}`, "private")
    const publicChannel = await createChannel(owner, workspaceId, `connect-public-b-${testRunId}`, "public")
    const [ownerSocket, outsiderSocket] = await Promise.all([connectedSocket(owner), connectedSocket(outsiderAdmin)])
    sockets.push(ownerSocket, outsiderSocket)
    await Promise.all([joinRoom(ownerSocket, `ws:${workspaceId}`), joinRoom(outsiderSocket, `ws:${workspaceId}`)])

    type Update = { connection: { id: string } }
    const seenByOutsider: string[] = []
    outsiderSocket.on("stream_connection:updated", (payload: Update) => seenByOutsider.push(payload.connection.id))
    const privateLink = invitedSnapshot(privateChannel.id)
    const publicLink = invitedSnapshot(publicChannel.id)
    const ownerGotPrivate = nextEvent<Update>(
      ownerSocket,
      "stream_connection:updated",
      (p) => p.connection.id === privateLink.id
    )
    const outsiderGotPublic = nextEvent<Update>(
      outsiderSocket,
      "stream_connection:updated",
      (p) => p.connection.id === publicLink.id
    )

    await owner.internalRequest("POST", "/internal/stream-connections", privateLink)
    await ownerGotPrivate
    await owner.internalRequest("POST", "/internal/stream-connections", publicLink)
    // Events reach one socket in order, so this arriving rules out the private one.
    await outsiderGotPublic

    expect(seenByOutsider).toEqual([publicLink.id])
  })
})
