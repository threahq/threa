import { describe, test, expect, beforeAll } from "bun:test"
import {
  TestClient,
  loginAs,
  createWorkspace,
  createChannel,
  sendMessage,
  getWorkspaceBootstrap,
  getSyncCatchUp,
} from "../client"

describe("Workspace bootstrap sync head", () => {
  let client: TestClient
  let workspaceId: string
  let streamId: string

  beforeAll(async () => {
    client = new TestClient()
    await loginAs(client, "sync-head-test@example.com", "Sync Head Test User")
    const workspace = await createWorkspace(client, "Sync Head Workspace")
    workspaceId = workspace.id
    const channel = await createChannel(client, workspaceId, "sync-head")
    streamId = channel.id
  })

  test("bootstrap returns a syncHead consistent with the catch-up endpoint", async () => {
    await sendMessage(client, workspaceId, streamId, "drives a sync-log entry")

    let bootstrapHead = "0"
    const deadline = Date.now() + 5000
    while (Date.now() < deadline) {
      bootstrapHead = (await getWorkspaceBootstrap(client, workspaceId)).syncHead ?? "0"
      if (BigInt(bootstrapHead) > 0n) break
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    expect(BigInt(bootstrapHead) > 0n).toBe(true)

    const catchUp = await getSyncCatchUp(client, workspaceId, "0")

    expect(BigInt(bootstrapHead)).toBeLessThanOrEqual(BigInt(catchUp.head))
  })
})
