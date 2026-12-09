import { describe, test, expect, beforeAll, beforeEach, afterEach, setDefaultTimeout } from "bun:test"

setDefaultTimeout(120_000)
import { io, Socket } from "socket.io-client"
import {
  TestClient,
  loginAs,
  createWorkspace,
  createScratchpad,
  sendMessage,
  listEvents,
  joinRoom,
  type StreamEvent,
} from "../client"

function getBaseUrl(): string {
  return process.env.TEST_BASE_URL || "http://localhost:3001"
}

function createSocket(client: TestClient): Socket {
  const cookies = (client as unknown as { cookies?: Map<string, string> }).cookies
  const socket = io(getBaseUrl(), {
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

function waitForCompanionResponse(
  socket: Socket,
  streamId: string,
  timeoutMs: number = 60_000
): Promise<{ event: any }> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      socket.off("message:created", handler)
      reject(new Error("Timeout waiting for companion response"))
    }, timeoutMs)

    const handler = (data: { streamId: string; event: any }) => {
      if (data.streamId === streamId && data.event?.actorType === "persona") {
        clearTimeout(timeout)
        socket.off("message:created", handler)
        resolve(data)
      }
    }

    socket.on("message:created", handler)
  })
}

describe("Companion Agent", () => {
  let client: TestClient
  let socket: Socket
  let workspaceId: string

  beforeAll(async () => {
    client = new TestClient()
    await loginAs(client, "companion-test@example.com", "Companion Test User")
    const workspace = await createWorkspace(client, "Companion Test Workspace")
    workspaceId = workspace.id
  })

  beforeEach(
    async () => {
      socket = createSocket(client)
      try {
        await connectSocket(socket)
      } catch (error) {
        if (!(error instanceof Error) || error.message !== "No session cookie") throw error
        socket.disconnect()
        socket = createSocket(client)
        await connectSocket(socket)
      }
    },
    { timeout: 30_000 }
  )

  afterEach(() => {
    if (socket) {
      socket.disconnect()
    }
  })

  describe("Companion Mode On", () => {
    test("should receive companion response when sending message to scratchpad", async () => {
      const stream = await createScratchpad(client, workspaceId)

      await joinRoom(socket, `ws:${workspaceId}:stream:${stream.id}`)

      const responsePromise = waitForCompanionResponse(socket, stream.id)

      await sendMessage(client, workspaceId, stream.id, "Hello companion!")

      const response = await responsePromise

      expect(response.event.eventType).toBe("message_created")
      expect(response.event.actorType).toBe("persona")
      expect(response.event.payload.contentMarkdown).toContain("stub response")
    })
  })

  describe("Companion Mode Off", () => {
    test("should not respond when companion mode is off", async () => {
      const stream = await createScratchpad(client, workspaceId, "off")

      await sendMessage(client, workspaceId, stream.id, "No companion here")

      const events = await listEvents(client, workspaceId, stream.id, ["message_created"])

      const personaEvents = events.filter((e: StreamEvent) => e.actorType === "persona")
      expect(personaEvents.length).toBe(0)

      const memberEvents = events.filter((e: StreamEvent) => e.actorType === "user")
      expect(memberEvents.length).toBe(1)
    })
  })
})
