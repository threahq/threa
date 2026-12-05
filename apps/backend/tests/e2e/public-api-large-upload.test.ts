/**
 * E2E tests for large uploads on the public API: start a reservation, sign
 * parts, PUT them straight to storage, and complete.
 *
 * Run with: bun test --preload ./tests/setup.ts tests/e2e/public-api-large-upload.test.ts
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Pool } from "pg"
import { uploadFileInParts } from "../../../../extensions/bot-runtime-client/src/large-upload"
import { SandboxSessionTokenService, StreamSandboxRepository } from "../../src/features/sandboxes"
import { PUBLIC_API_ROUTES, type OperationId } from "../../src/features/public-api/routes"
import { personaId, sessionId } from "../../src/lib/id"
import { TestClient, createChannel, createWorkspace, loginAs } from "../client"
import { createTestServerPool } from "../integration/setup"

const testRunId = Math.random().toString(36).slice(2)
const MIB = 1024 * 1024
const GIB = 1024 * MIB
const SCOPES = ["attachments:write", "attachments:read", "messages:write"]

const baseUrl = () => process.env.TEST_BASE_URL || "http://localhost:3001"

async function call<T = any>(path: string, token: string, body?: unknown): Promise<{ status: number; data: T }> {
  const response = await fetch(`${baseUrl()}${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await response.text()
  return { status: response.status, data: text ? JSON.parse(text) : null }
}

function responseSchema(operationId: OperationId) {
  return PUBLIC_API_ROUTES.find((route) => route.operationId === operationId)!.responseSchema
}

interface Workspace {
  id: string
  channelId: string
  botKey: string
  otherBotKey: string
  userKey: string
}

async function setFlag(workspaceId: string, subjectType: "workspace" | "user", subjectId: string) {
  const client = new TestClient()
  const { status } = await client.internalRequest("POST", "/internal/feature-flags", {
    workspaceId,
    subjectType,
    subjectId,
    overrides: { largeUploads: "on" },
  })
  expect(status).toBe(204)
}

async function setupWorkspace(pool: Pool, name: string, flag: "workspace" | "user" | "off") {
  const client = new TestClient()
  const user = await loginAs(client, `${name}-large-${testRunId}@test.com`, `${name} ${testRunId}`)
  const workspace = await createWorkspace(client, `${name} large WS ${testRunId}`)
  // No control-plane in the e2e harness: seed the permissions mirror user keys and sandbox tokens check.
  await pool.query(
    `INSERT INTO workspace_user_permissions (workspace_id, workos_user_id, role_slugs, status, last_event_at)
     VALUES ($1, $2, '{owner}', 'active', now()) ON CONFLICT DO NOTHING`,
    [workspace.id, user.id]
  )
  const channel = await createChannel(client, workspace.id, `${name}-large-${testRunId}`, "public")

  const createBotKey = async (slug: string) => {
    const bot = await client.post<{ data: { id: string } }>(`/api/workspaces/${workspace.id}/bots`, {
      type: "shared",
      name: `${slug} ${testRunId}`,
      slug: `${slug}-${testRunId}`,
    })
    const botId = bot.data.data.id
    await client.post(`/api/workspaces/${workspace.id}/bots/${botId}/streams/${channel.id}/grant`, {})
    const key = await client.post<{ value: string }>(`/api/workspaces/${workspace.id}/bots/${botId}/keys`, {
      name: `${slug}-key`,
      scopes: SCOPES,
    })
    return key.data.value
  }
  const userKey = await client.post<{ value: string }>(`/api/workspaces/${workspace.id}/user-api-keys`, {
    name: `${name}-user-key`,
    scopes: SCOPES,
  })
  expect(userKey.status).toBe(201)

  if (flag === "workspace") await setFlag(workspace.id, "workspace", workspace.id)
  if (flag === "user") await setFlag(workspace.id, "user", user.id)

  return {
    workspace: {
      id: workspace.id,
      channelId: channel.id,
      botKey: await createBotKey(`${name}-bot`),
      otherBotKey: await createBotKey(`${name}-other`),
      userKey: userKey.data.value,
    } satisfies Workspace,
    workosUserId: user.id,
    client,
  }
}

const startPath = (workspaceId: string) => `/api/v1/workspaces/${workspaceId}/attachments/uploads`
const partsPath = (workspaceId: string, attachmentId: string) =>
  `/api/v1/workspaces/${workspaceId}/attachments/${attachmentId}/parts`
const completePath = (workspaceId: string, attachmentId: string) =>
  `/api/v1/workspaces/${workspaceId}/attachments/${attachmentId}/complete`

const startBody = (sizeBytes: number) => ({ filename: "large.bin", mimeType: "application/octet-stream", sizeBytes })
const tooLarge = (maxSizeBytes: number) => ({
  status: 400,
  data: { error: expect.any(String), code: "ATTACHMENT_TOO_LARGE", details: { maxSizeBytes } },
})

describe("Public API v1 — large uploads", () => {
  let pool: Pool
  let on: Workspace
  let userOnly: Workspace
  let off: Workspace
  let sandboxToken: string

  beforeAll(async () => {
    pool = createTestServerPool()
    const onSetup = await setupWorkspace(pool, "on", "workspace")
    on = onSetup.workspace
    userOnly = (await setupWorkspace(pool, "useronly", "user")).workspace
    off = (await setupWorkspace(pool, "off", "off")).workspace

    const { data } = await onSetup.client.get<{ data: { users: Array<{ id: string; workosUserId: string }> } }>(
      `/api/workspaces/${on.id}/bootstrap`
    )
    await StreamSandboxRepository.insertIfAbsent(pool, {
      workspaceId: on.id,
      streamId: on.channelId,
      sandboxId: `box-${on.channelId}`,
      runner: "fake",
      internet: false,
    })
    const minted = await new SandboxSessionTokenService({ pool }).mint({
      workspaceId: on.id,
      invokingUserId: data.data.users.find((u) => u.workosUserId === onSetup.workosUserId)!.id,
      personaId: personaId(),
      sessionId: sessionId(),
      streamId: on.channelId,
      capturedStreamIds: [on.channelId],
      ttlSec: 300,
    })
    sandboxToken = minted.value
  }, 30_000)

  afterAll(async () => {
    await pool.end()
  })

  test("should upload a 101 MiB file in parts with a bot key when the workspace flag is on", async () => {
    const sizeBytes = 101 * MIB
    const started = await call(startPath(on.id), on.botKey, startBody(sizeBytes))
    expect(started.status).toBe(201)
    responseSchema("startAttachmentUpload").parse(started.data)
    const { attachment, partSizeBytes, partCount } = started.data.data
    expect({ partSizeBytes, partCount, sizeBytes: attachment.sizeBytes }).toEqual({
      partSizeBytes: 16 * MIB,
      partCount: 7,
      sizeBytes,
    })

    const signed = await call(partsPath(on.id, attachment.id), on.botKey, {
      partNumbers: Array.from({ length: partCount }, (_, i) => i + 1),
    })
    expect(signed.status).toBe(200)
    responseSchema("signAttachmentUploadParts").parse(signed.data)
    for (const part of signed.data.data.parts as { partNumber: number; url: string; sizeBytes: number }[]) {
      const put = await fetch(part.url, { method: "PUT", body: Buffer.alloc(part.sizeBytes, part.partNumber) })
      expect(put.status).toBe(200)
    }

    const completed = await call(completePath(on.id, attachment.id), on.botKey, {})
    const repeated = await call(completePath(on.id, attachment.id), on.botKey, {})
    responseSchema("completeAttachmentUpload").parse(completed.data)

    const sent = await call(`/api/v1/workspaces/${on.id}/streams/${on.channelId}/messages`, on.botKey, {
      content: `[large.bin](attachment:${attachment.id})`,
    })
    expect(sent.status).toBe(201)
    const details = await call(`/api/v1/workspaces/${on.id}/attachments/${attachment.id}`, on.botKey)
    const content = await fetch(`${baseUrl()}/api/v1/workspaces/${on.id}/attachments/${attachment.id}/content`, {
      headers: { Authorization: `Bearer ${on.botKey}` },
    })
    const downloaded = await content.arrayBuffer()

    expect({
      completed: { status: completed.status, id: completed.data.data.id, sizeBytes: completed.data.data.sizeBytes },
      repeated: { status: repeated.status, id: repeated.data.data.id },
      details: { status: details.status, sizeBytes: details.data.data.sizeBytes },
      content: { status: content.status, byteLength: downloaded.byteLength },
    }).toEqual({
      completed: { status: 201, id: attachment.id, sizeBytes },
      repeated: { status: 201, id: attachment.id },
      details: { status: 200, sizeBytes },
      content: { status: 200, byteLength: sizeBytes },
    })
  }, 60_000)

  test("should upload a 101 MiB file from disk with the client uploader and read it back", async () => {
    const sizeBytes = 101 * MIB
    const path = join(mkdtempSync(join(tmpdir(), "large-upload-e2e-")), "client.bin")
    writeFileSync(path, Buffer.alloc(sizeBytes, 7))
    try {
      const uploaded = await uploadFileInParts(
        { workspaceUrl: `${baseUrl()}/api/v1/workspaces/${on.id}`, apiKey: on.botKey },
        { path, filename: "client.bin", mimeType: "application/octet-stream", sizeBytes }
      )
      const sent = await call(`/api/v1/workspaces/${on.id}/streams/${on.channelId}/messages`, on.botKey, {
        content: `[client.bin](attachment:${uploaded.id})`,
      })
      expect(sent.status).toBe(201)
      const details = await call(`/api/v1/workspaces/${on.id}/attachments/${uploaded.id}`, on.botKey)
      const content = await fetch(`${baseUrl()}/api/v1/workspaces/${on.id}/attachments/${uploaded.id}/content`, {
        headers: { Authorization: `Bearer ${on.botKey}` },
      })
      const downloaded = await content.arrayBuffer()

      expect({
        uploaded: { filename: uploaded.filename, sizeBytes: uploaded.sizeBytes },
        details: { status: details.status, sizeBytes: details.data.data.sizeBytes },
        content: { status: content.status, byteLength: downloaded.byteLength },
      }).toEqual({
        uploaded: { filename: "client.bin", sizeBytes },
        details: { status: 200, sizeBytes },
        content: { status: 200, byteLength: sizeBytes },
      })
    } finally {
      rmSync(path, { force: true })
    }
  }, 60_000)

  test("should start an upload with a user key when the flag is on for that user only", async () => {
    const userStart = await call(startPath(userOnly.id), userOnly.userKey, startBody(200 * MIB))
    const botStart = await call(startPath(userOnly.id), userOnly.botKey, startBody(200 * MIB))
    expect({
      user: { status: userStart.status, partCount: userStart.data.data?.partCount },
      bot: botStart,
    }).toEqual({ user: { status: 201, partCount: 13 }, bot: tooLarge(100 * MIB) })
  })

  test("should reject with maxSizeBytes of 100 MiB when the flag is off", async () => {
    expect({
      bot: await call(startPath(off.id), off.botKey, startBody(101 * MIB)),
      user: await call(startPath(off.id), off.userKey, startBody(101 * MIB)),
    }).toEqual({ bot: tooLarge(100 * MIB), user: tooLarge(100 * MIB) })
  })

  test("should reject a file of 100 MiB or less, and a file over 5 GiB with maxSizeBytes of 5 GiB", async () => {
    const small = await call(startPath(on.id), on.botKey, startBody(100 * MIB))
    expect({
      small: { status: small.status, code: small.data.code },
      overMax: await call(startPath(on.id), on.botKey, startBody(5 * GIB + 1)),
    }).toEqual({ small: { status: 400, code: "USE_SINGLE_REQUEST_UPLOAD" }, overMax: tooLarge(5 * GIB) })
  })

  test("should answer 404 when another key's reservation is signed or completed", async () => {
    const started = await call(startPath(on.id), on.botKey, startBody(101 * MIB))
    const attachmentId = started.data.data.attachment.id
    const sign = await call(partsPath(on.id, attachmentId), on.otherBotKey, { partNumbers: [1] })
    const complete = await call(completePath(on.id, attachmentId), on.userKey, {})
    expect({ sign: sign.status, signCode: sign.data.code, complete: complete.status }).toEqual({
      sign: 404,
      signCode: "NOT_FOUND",
      complete: 404,
    })
  })

  test("should answer 404 when a sandbox token calls any of the three", async () => {
    const started = await call(startPath(on.id), on.botKey, startBody(101 * MIB))
    const attachmentId = started.data.data.attachment.id
    expect({
      start: (await call(startPath(on.id), sandboxToken, startBody(101 * MIB))).status,
      sign: (await call(partsPath(on.id, attachmentId), sandboxToken, { partNumbers: [1] })).status,
      complete: (await call(completePath(on.id, attachmentId), sandboxToken, {})).status,
    }).toEqual({ start: 404, sign: 404, complete: 404 })
  })

  test("should answer 409 with the missing part numbers when completed early", async () => {
    const started = await call(startPath(on.id), on.botKey, startBody(101 * MIB))
    const attachmentId = started.data.data.attachment.id
    const outOfRange = await call(partsPath(on.id, attachmentId), on.botKey, { partNumbers: [0, 8] })
    const early = await call(completePath(on.id, attachmentId), on.botKey, {})
    expect({ outOfRange, early }).toEqual({
      outOfRange: {
        status: 400,
        data: { error: expect.any(String), code: "INVALID_PART_NUMBERS", details: { invalidPartNumbers: [0, 8] } },
      },
      early: {
        status: 409,
        data: {
          error: expect.any(String),
          code: "PARTS_MISSING",
          details: { missingPartNumbers: [1, 2, 3, 4, 5, 6, 7] },
        },
      },
    })
  })
})
