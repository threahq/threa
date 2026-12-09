import { expect } from "bun:test"
import { getIsolatedTestTemplate, trackIsolatedTestDatabase } from "../setup"
import { Pool, type PoolClient } from "pg"
import { BLOCK_ID_PATTERN, type JSONContent } from "@threahq/types"
import { BLOCK_ID_NODE_TYPES } from "@threahq/prosemirror/schema"
import { createDatabasePool } from "../../src/db"
import { botChannelAccessId, linkPreviewId, streamId, userId, workspaceId } from "../../src/lib/id"
import type { Querier } from "../../src/db"
import { UserRepository, type InsertUserParams } from "../../src/features/workspaces"
import { getTestDatabaseTarget, quoteDatabaseIdentifier, testDatabaseUrl } from "../test-database"
import { createS3Client, createS3Storage, type StorageProvider } from "../../src/lib/storage/s3-client"
import { BotRuntimeService } from "../../src/features/bot-runtimes"
import { StreamService } from "../../src/features/streams"
import { LabelAssignmentService, LabelService } from "../../src/features/labels"
import { BotChannelService } from "../../src/features/api-keys"
import { BotRepository } from "../../src/features/public-api/bot-repository"
import { BotChannelAccessRepository } from "../../src/features/api-keys"
import { LinkPreviewRepository, normalizeUrl } from "../../src/features/link-previews"

export { withClient, withTransaction } from "../../src/db"

export function botRuntimeServiceFor(pool: Pool): BotRuntimeService {
  const labelAssignmentService = new LabelAssignmentService({
    pool,
    labelService: new LabelService({ pool }),
    botChannelService: new BotChannelService({ pool }),
  })
  return new BotRuntimeService({ pool, streamService: new StreamService(pool), labelAssignmentService })
}

export function createTestStorage(): StorageProvider {
  const env = (name: string) => {
    const value = process.env[name]
    if (!value) throw new Error(`${name} is unset: call createTestStorage from a hook, after the test-server preload`)
    return value
  }
  const config = {
    bucket: env("S3_BUCKET"),
    region: env("S3_REGION"),
    accessKeyId: env("S3_ACCESS_KEY_ID"),
    secretAccessKey: env("S3_SECRET_ACCESS_KEY"),
    endpoint: env("S3_ENDPOINT"),
  }
  return createS3Storage(config, createS3Client(config))
}

export function createTestServerPool(): Pool {
  return createDatabasePool(getTestDatabaseTarget().connectionUrl)
}

export async function setupTestDatabase(): Promise<Pool> {
  return (await setupIsolatedTestDatabase("file")).pool
}

export async function setupIsolatedTestDatabase(label: string): Promise<{ pool: Pool; cleanup: () => Promise<void> }> {
  return createTrackedTestDatabase(label, await getIsolatedTestTemplate())
}

export async function setupEmptyTestDatabase(label: string): Promise<{ pool: Pool; cleanup: () => Promise<void> }> {
  return createTrackedTestDatabase(label, null)
}

async function createTrackedTestDatabase(
  label: string,
  template: string | null
): Promise<{ pool: Pool; cleanup: () => Promise<void> }> {
  const safeLabel = label
    .toLowerCase()
    .replaceAll(/[^a-z0-9]/g, "_")
    .slice(0, 24)
  const databaseName = `threa_test_${safeLabel}_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`
  const target = getTestDatabaseTarget()
  const adminPool = new Pool({ connectionString: target.adminUrl })
  const databaseIdentifier = quoteDatabaseIdentifier(databaseName)
  let pool: Pool | null = null
  let databaseCreated = false

  try {
    await adminPool.query(
      template
        ? `CREATE DATABASE ${databaseIdentifier} TEMPLATE ${quoteDatabaseIdentifier(template)}`
        : `CREATE DATABASE ${databaseIdentifier}`
    )
    databaseCreated = true

    pool = createDatabasePool(testDatabaseUrl(databaseName))
  } catch (error) {
    if (pool) await pool.end()
    if (databaseCreated) await adminPool.query(`DROP DATABASE ${databaseIdentifier} WITH (FORCE)`)
    await adminPool.end()
    throw error
  }

  const endPool = pool.end.bind(pool)
  let cleaning: Promise<void> | undefined
  const cleanup = () =>
    (cleaning ??= (async () => {
      await endPool()
      await adminPool.query(`DROP DATABASE ${databaseIdentifier} WITH (FORCE)`)
      untrack()
      await adminPool.end()
    })())
  const untrack = trackIsolatedTestDatabase(cleanup)
  pool.end = cleanup as Pool["end"]
  return { pool, cleanup }
}

export interface BotRuntimeFixture {
  pool: Pool
  workspace: string
  stream: string
  author: string
  bot: string
  cleanup: () => Promise<void>
}

export async function seedBotRuntimeFixture(options: {
  label: string
  instanceIds: string[]
}): Promise<BotRuntimeFixture> {
  const isolated = await setupIsolatedTestDatabase(options.label)
  const pool = isolated.pool
  const workspace = workspaceId()
  const stream = streamId()
  const author = userId()
  const bot = `bot_${crypto.randomUUID().slice(0, 8)}`

  try {
    await pool.query(
      "INSERT INTO streams (id, workspace_id, type, visibility, created_by) VALUES ($1, $2, 'scratchpad', 'private', $3)",
      [stream, workspace, author]
    )
    await BotRepository.create(pool, {
      id: bot,
      workspaceId: workspace,
      type: "personal",
      ownerUserId: author,
      traits: ["active-scratchpad", "mentionable"],
      slug: `bot-${crypto.randomUUID().slice(0, 8)}`,
      name: "Runtime fixture bot",
    })
    await BotChannelAccessRepository.grantAccess(pool, {
      id: botChannelAccessId(),
      workspaceId: workspace,
      botId: bot,
      streamId: stream,
      grantedBy: author,
    })
    for (const instanceId of options.instanceIds) {
      await pool.query(
        `INSERT INTO bot_runtime_instances
           (id, workspace_id, bot_id, instance_id, runtime_kind, status, accepting_invocations, manifest)
         VALUES ($1, $2, $3, $4, 'openclaw', 'available', TRUE, NULL)`,
        [`bri_${crypto.randomUUID().replaceAll("-", "")}`, workspace, bot, instanceId]
      )
    }
    await new BotRuntimeService({ pool }).setActiveActor({
      workspaceId: workspace,
      rootStreamId: stream,
      actorType: "bot",
      actorId: bot,
      createdBy: author,
    })
  } catch (error) {
    await isolated.cleanup()
    throw error
  }

  return {
    pool,
    workspace,
    stream,
    author,
    bot,
    cleanup: () => isolated.cleanup(),
  }
}

export async function withTestTransaction<T>(pool: Pool, callback: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect()
  try {
    await client.query("BEGIN")
    const result = await callback(client)
    await client.query("ROLLBACK")
    return result
  } catch (error) {
    await client.query("ROLLBACK")
    throw error
  } finally {
    client.release()
  }
}

export function withMintedBlockIds(doc: JSONContent): JSONContent {
  const stamp = (node: JSONContent): JSONContent => {
    const content = node.content?.map(stamp)
    const attrs = BLOCK_ID_NODE_TYPES.includes(node.type ?? "")
      ? { ...node.attrs, blockId: expect.stringMatching(BLOCK_ID_PATTERN) }
      : node.attrs
    return { ...node, ...(attrs && { attrs }), ...(content && { content }) }
  }
  return stamp(doc)
}

export async function deleteAllStreams(db: Querier, exceptId?: string): Promise<void> {
  await db.query(
    "DELETE FROM streams WHERE id IN (SELECT id FROM streams WHERE id IS DISTINCT FROM $1 ORDER BY id FOR UPDATE)",
    [exceptId ?? null]
  )
}

export function testContentJson(text: string) {
  return { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] }
}

export function testMessageContent(content: string) {
  return {
    contentJson: testContentJson(content),
    contentMarkdown: content,
  }
}

export async function refusal(pending: Promise<unknown>): Promise<{ status?: number; code?: string } | null> {
  try {
    await pending
  } catch (error) {
    const { status, code } = error as { status?: number; code?: string }
    return { status, code }
  }
  return null
}

export async function addTestMember(
  db: Querier,
  workspaceId: string,
  workosUserId: string,
  role: InsertUserParams["role"] = "member"
) {
  const id = userId()
  const normalizedWorkosUserId = workosUserId.toLowerCase()
  return UserRepository.insert(db, {
    id,
    workspaceId,
    workosUserId,
    email: `${normalizedWorkosUserId}@test.local`,
    name: `Test ${normalizedWorkosUserId.slice(-8)}`,
    role,
    slug: `test-${id}`,
  })
}

export async function seedCompletedLinkPreview(
  db: Querier,
  params: { workspaceId: string; messageId: string; url: string; title: string }
): Promise<void> {
  const preview = await LinkPreviewRepository.insert(db, {
    id: linkPreviewId(),
    workspaceId: params.workspaceId,
    url: params.url,
    normalizedUrl: normalizeUrl(params.url),
    contentType: "website",
  })
  await LinkPreviewRepository.updateMetadata(db, params.workspaceId, preview.id, {
    title: params.title,
    status: "completed",
  })
  await LinkPreviewRepository.linkToMessage(db, params.workspaceId, params.messageId, preview.id, 0)
}
