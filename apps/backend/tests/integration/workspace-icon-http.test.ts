import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { Pool } from "pg"
import sharp from "sharp"
import { getBaseUrl } from "../setup"
import { getTestDatabaseTarget } from "../test-database"
import { TestClient, createWorkspace, getWorkspaceBootstrap, joinWorkspace, loginAs } from "../client"

const runId = Math.random().toString(36).slice(2, 8)

interface IconWorkspace {
  id: string
  iconKey: string | null
}

function squarePng(color: string): Promise<Buffer> {
  return sharp({ create: { width: 300, height: 300, channels: 3, background: color } })
    .png()
    .toBuffer()
}

function iconPath(workspaceId: string, iconKey: string, size: 256 | 64): string {
  return `/api/workspaces/${workspaceId}/icon/${iconKey.split("/").pop()}.${size}.webp`
}

describe("workspace icon over HTTP", () => {
  let pool: Pool
  let workspaceId: string
  const admin = new TestClient()
  const member = new TestClient()

  async function upload(client: TestClient, content: Buffer | string, mimeType: string) {
    return client.uploadFile<{ workspace: IconWorkspace; code?: string }>(
      `/api/workspaces/${workspaceId}/icon`,
      { content, filename: "icon", mimeType },
      undefined,
      undefined,
      "icon"
    )
  }

  async function iconEvents() {
    const result = await pool.query<{ payload: unknown }>(
      "SELECT payload FROM outbox WHERE event_type = 'workspace:icon_updated' AND payload->>'workspaceId' = $1 ORDER BY id",
      [workspaceId]
    )
    return result.rows.map((row) => row.payload)
  }

  beforeAll(async () => {
    pool = new Pool({ connectionString: getTestDatabaseTarget().connectionUrl })
    await loginAs(admin, `ws-icon-owner-${runId}@test.com`, "Owner")
    workspaceId = (await createWorkspace(admin, `Icon ${runId}`)).id
    await loginAs(member, `ws-icon-member-${runId}@test.com`, "Member")
    await joinWorkspace(member, workspaceId, "member")
  })

  afterAll(async () => {
    await pool.end()
  })

  test("should store the icon and answer the workspace with its key when an admin uploads an image", async () => {
    const uploaded = await upload(admin, await squarePng("#2050c0"), "image/png")
    const iconKey = uploaded.data.workspace.iconKey!
    const fetched = await admin.get<{ workspace: IconWorkspace }>(`/api/workspaces/${workspaceId}`)
    const bootstrap = await getWorkspaceBootstrap(admin, workspaceId)
    const served = await fetch(`${getBaseUrl()}${iconPath(workspaceId, iconKey, 256)}`)
    const metadata = await sharp(Buffer.from(await served.arrayBuffer())).metadata()

    expect({
      status: uploaded.status,
      iconKey,
      fetched: fetched.data.workspace.iconKey,
      bootstrap: (bootstrap.workspace as unknown as IconWorkspace).iconKey,
      served: {
        status: served.status,
        cacheControl: served.headers.get("cache-control"),
        resourcePolicy: served.headers.get("cross-origin-resource-policy"),
        format: metadata.format,
        width: metadata.width,
        height: metadata.height,
      },
      events: await iconEvents(),
    }).toEqual({
      status: 200,
      iconKey: expect.stringMatching(new RegExp(`^avatars/${workspaceId}/workspace/\\d+$`)),
      fetched: iconKey,
      bootstrap: iconKey,
      served: {
        status: 200,
        cacheControl: "public, max-age=31536000, immutable",
        resourcePolicy: "cross-origin",
        format: "webp",
        width: 256,
        height: 256,
      },
      events: expect.arrayContaining([{ workspaceId, iconKey }]),
    })
  })

  test("should delete the replaced icon's files when a new one is uploaded", async () => {
    const first = (await upload(admin, await squarePng("#c02050"), "image/png")).data.workspace.iconKey!
    const second = await upload(admin, await squarePng("#20c050"), "image/png")
    const secondKey = second.data.workspace.iconKey!

    const deadline = Date.now() + 5000
    let oldStatus = 200
    while (oldStatus !== 404 && Date.now() < deadline) {
      oldStatus = (await fetch(`${getBaseUrl()}${iconPath(workspaceId, first, 256)}`)).status
      if (oldStatus !== 404) await new Promise((resolve) => setTimeout(resolve, 100))
    }
    const newStatus = (await fetch(`${getBaseUrl()}${iconPath(workspaceId, secondKey, 256)}`)).status

    expect({ replaced: secondKey !== first, oldStatus, newStatus }).toEqual({
      replaced: true,
      oldStatus: 404,
      newStatus: 200,
    })
  })

  test("should clear the icon and emit the event with a null key when an admin removes it", async () => {
    const removed = await admin.delete<{ workspace: IconWorkspace }>(`/api/workspaces/${workspaceId}/icon`)
    const row = await pool.query("SELECT icon_key FROM workspaces WHERE id = $1", [workspaceId])
    const events = await iconEvents()

    expect({
      status: removed.status,
      iconKey: removed.data.workspace.iconKey,
      stored: row.rows[0],
      lastEvent: events.at(-1),
    }).toEqual({
      status: 200,
      iconKey: null,
      stored: { icon_key: null },
      lastEvent: { workspaceId, iconKey: null },
    })
  })

  test("should refuse the upload when the user is not an admin", async () => {
    const refused = await upload(member, await squarePng("#000000"), "image/png")
    expect(refused.status).toBe(403)
  })

  test("should refuse a file that is not an image", async () => {
    const refused = await upload(admin, Buffer.from("definitely not an image"), "image/png")
    expect({ status: refused.status, code: refused.data.code }).toEqual({
      status: 400,
      code: "WORKSPACE_ICON_INVALID",
    })
  })

  test("should refuse the upload when no file is attached", async () => {
    const refused = await admin.post<{ code: string }>(`/api/workspaces/${workspaceId}/icon`)
    expect({ status: refused.status, code: refused.data.code }).toEqual({ status: 400, code: "NO_FILE" })
  })
})
