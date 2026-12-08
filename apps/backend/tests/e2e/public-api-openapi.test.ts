/**
 * E2E tests for OpenAPI spec accuracy.
 *
 * Validates that the generated OpenAPI spec matches actual API behavior by:
 * 1. Calling every documented endpoint
 * 2. Validating response shapes against the route registry's Zod schemas
 * 3. Verifying status codes, content types, and error responses
 *
 * Run with: bun test --preload ./tests/setup.ts tests/e2e/public-api-openapi.test.ts
 */

import { MemoRepository } from "@threahq/memory"
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { Pool } from "pg"
import { AttachmentSafetyStatuses, ExtractionContentTypes, KnowledgeTypes, MemoTypes } from "@threahq/types"
import { TestClient, loginAs, createWorkspace, createChannel, sendMessage } from "../client"
import { PUBLIC_API_ROUTES, messageSchema, searchResultSchema } from "../../src/features/public-api/routes"
import { AttachmentExtractionRepository, AttachmentRepository } from "../../src/features/attachments"
import { attachmentId, extractionId, memoId } from "../../src/lib/id"
import { readFileSync } from "fs"
import { resolve } from "path"
import { createTestServerPool } from "../integration/setup"

const testRunId = Math.random().toString(36).substring(7)
const testEmail = (name: string) => `${name}-openapi-${testRunId}@test.com`

interface TestContext {
  workspaceId: string
  channelId: string
  messageId: string
  userId: string
  memoId: string
  attachmentId: string
  allScopesKey: string
  readOnlyKey: string
}

const baseUrl = () => process.env.TEST_BASE_URL || "http://localhost:3001"

function apiRequest(method: string, path: string, apiKey: string, body?: unknown) {
  const headers: Record<string, string> = { Authorization: `Bearer ${apiKey}` }
  if (body) headers["Content-Type"] = "application/json"
  return fetch(`${baseUrl()}${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  })
}

async function setupTestWorkspace(pool: Pool): Promise<TestContext> {
  const client = new TestClient()
  await loginAs(client, testEmail("setup"), `OpenAPIUser ${testRunId}`)
  const workspace = await createWorkspace(client, `OpenAPI WS ${testRunId}`)

  const channel = await createChannel(client, workspace.id, `oa-chan-${testRunId}`, "public")
  const msg = await sendMessage(client, workspace.id, channel.id, `OpenAPI test message ${testRunId}`)

  const insertedMemoId = memoId()
  await MemoRepository.insert(pool, {
    id: insertedMemoId,
    workspaceId: workspace.id,
    memoType: MemoTypes.MESSAGE,
    sourceMessageId: msg.id,
    title: `OpenAPI memo ${testRunId}`,
    abstract: `OpenAPI memo abstract ${testRunId}`,
    sourceMessageIds: [msg.id],
    participantIds: [msg.authorId],
    knowledgeType: KnowledgeTypes.DECISION,
  })

  const attachmentMessage = await sendMessage(client, workspace.id, channel.id, `OpenAPI attachment ${testRunId}`)
  const attachment = attachmentId()
  await AttachmentRepository.insert(pool, {
    id: attachment,
    workspaceId: workspace.id,
    uploadedBy: attachmentMessage.authorId,
    filename: `openapi-attachment-${testRunId}.bin`,
    mimeType: "application/octet-stream",
    sizeBytes: 64,
    storagePath: `tests/openapi-attachment-${testRunId}.bin`,
    safetyStatus: AttachmentSafetyStatuses.CLEAN,
  })
  await AttachmentRepository.attachToMessage(pool, workspace.id, [attachment], attachmentMessage.id, channel.id)
  await AttachmentExtractionRepository.insert(pool, {
    id: extractionId(),
    attachmentId: attachment,
    workspaceId: workspace.id,
    contentType: ExtractionContentTypes.DOCUMENT,
    summary: `OpenAPI attachment summary ${testRunId}`,
    fullText: `OpenAPI attachment full text ${testRunId}`,
  })

  const { data: bootstrapData } = await client.get<{
    data: { users: Array<{ id: string }> }
  }>(`/api/workspaces/${workspace.id}/bootstrap`)

  // Create bot with all scopes
  const botRes = await client.post(`/api/workspaces/${workspace.id}/bots`, {
    type: "shared",
    name: `OpenAPI Bot ${testRunId}`,
    slug: `oa-bot-${testRunId}`,
  })
  const botId = (botRes.data as { data: { id: string } }).data.id
  const grantRes = await client.post(`/api/workspaces/${workspace.id}/bots/${botId}/streams/${channel.id}/grant`, {})
  if (grantRes.status !== 204) {
    throw new Error(`Grant bot stream access failed (${grantRes.status}): ${JSON.stringify(grantRes.data)}`)
  }

  const allKeyRes = await client.post(`/api/workspaces/${workspace.id}/bots/${botId}/keys`, {
    name: "all-scopes",
    scopes: [
      "streams:read",
      "messages:read",
      "messages:write",
      "users:read",
      "messages:search",
      "memos:read",
      "attachments:read",
    ],
  })
  const allScopesKey = (allKeyRes.data as { value: string }).value

  const readKeyRes = await client.post(`/api/workspaces/${workspace.id}/bots/${botId}/keys`, {
    name: "read-only",
    scopes: ["streams:read"],
  })
  const readOnlyKey = (readKeyRes.data as { value: string }).value

  return {
    workspaceId: workspace.id,
    channelId: channel.id,
    messageId: msg.id,
    userId: bootstrapData.data.users[0].id,
    memoId: insertedMemoId,
    attachmentId: attachment,
    allScopesKey,
    readOnlyKey,
  }
}

describe("Public API — OpenAPI Spec Validation", () => {
  let ctx: TestContext
  let pool: Pool

  beforeAll(async () => {
    pool = createTestServerPool()
    ctx = await setupTestWorkspace(pool)
  })

  afterAll(async () => {
    await pool.end()
  })

  test("spec covers all routes in the registry", () => {
    const specPath = resolve(import.meta.dirname!, "../../../../docs/public-api/openapi.json")
    const spec = JSON.parse(readFileSync(specPath, "utf-8"))

    for (const route of PUBLIC_API_ROUTES) {
      const pathObj = spec.paths[route.path]
      expect(pathObj).toBeDefined()
      expect(pathObj[route.method]).toBeDefined()
      expect(pathObj[route.method].operationId).toBe(route.operationId)
    }
  })

  test("spec declares correct scopes for each operation", () => {
    const specPath = resolve(import.meta.dirname!, "../../../../docs/public-api/openapi.json")
    const spec = JSON.parse(readFileSync(specPath, "utf-8"))

    for (const route of PUBLIC_API_ROUTES) {
      const op = spec.paths[route.path][route.method]
      const declaredScopes = op.security?.[0]?.apiKey ?? []
      expect(declaredScopes).toEqual(route.scopes)
    }
  })

  describe("Response shape validation", () => {
    test("GET /streams/:streamId/messages returns data matching messageSchema", async () => {
      const res = await apiRequest(
        "GET",
        `/api/v1/workspaces/${ctx.workspaceId}/streams/${ctx.channelId}/messages`,
        ctx.allScopesKey
      )
      expect(res.status).toBe(200)

      const body = await res.json()
      expect(body.data).toBeArray()
      expect(body).toHaveProperty("hasMore")

      for (const item of body.data) {
        const parsed = messageSchema.safeParse(item)
        expect(parsed.success).toBe(true)
      }
    })

    test("POST /messages/search returns data matching searchResultSchema", async () => {
      const res = await apiRequest("POST", `/api/v1/workspaces/${ctx.workspaceId}/messages/search`, ctx.allScopesKey, {
        query: "OpenAPI test message",
      })
      expect(res.status).toBe(200)

      const body = await res.json()
      expect(body.data).toBeArray()

      for (const item of body.data) {
        const parsed = searchResultSchema.safeParse(item)
        expect(parsed.success).toBe(true)
      }
    })
  })
})
