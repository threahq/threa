import { randomBytes } from "node:crypto"
import type { Server } from "node:http"
import type { AddressInfo } from "node:net"
import {
  createDatabasePool,
  hashApiKey,
  integrationKeyId,
  splitKeyPrefix,
  sql,
  userId as mintUserId,
} from "@threahq/backend-common"
import type { IngestBatchResponse, IngestOffContainersResponse, IngestOp } from "@threahq/types"
import { INTEGRATION_KEY_PREFIX } from "../src/auth/key-service"
import { IntegrationKeyRepository } from "../src/auth/keys-repository"
import { composeMemory, type ComposedMemory } from "../src/compose"
import type { ConnectConfig } from "../src/config"
import { createStubAIParts, type MemoryAIParts } from "../src/main-deps"
import type { TestDatabase } from "@threahq/backend-common/test-database"
import { createTestDatabase } from "./database"

export const SYNTHETIC_TEAM_ID = "T0SYNTH00"

const POLL_MS = 25
const POLL_TIMEOUT_MS = 10_000

/** Polls `read` until it returns a value other than null; throws after ten seconds. */
export async function until<T>(read: () => Promise<T | null> | T | null): Promise<T> {
  const deadline = Date.now() + POLL_TIMEOUT_MS
  for (;;) {
    const value = await read()
    if (value !== null) return value
    if (Date.now() > deadline) throw new Error("Condition not met in time")
    await Bun.sleep(POLL_MS)
  }
}

export interface SeedUserParams {
  workspaceId: string
  name: string
  /** Links the user to `slack:<externalUserId>` in team `T0SYNTH00`. */
  externalUserId?: string
  guest?: boolean
  external?: boolean
  deactivated?: boolean
}

export interface MemoryTestApp {
  db: TestDatabase
  memory: ComposedMemory
  baseUrl: string
  /** A fresh workspace and its plaintext integration key for `slack`. */
  createWorkspace: () => Promise<{ workspaceId: string; integrationKey: string }>
  /** Writes an active integration key for another source into an existing workspace; returns its plaintext. */
  integrationKeyFor: (workspaceId: string, source: string) => Promise<string>
  /** Writes the record user and its ingest standing directly, as ingest would; returns the `usr_` id. */
  seedUser: (params: SeedUserParams) => Promise<string>
  personalKeyFor: (workspaceId: string, userId: string) => Promise<string>
  /** POSTs one batch to the ingest API with the integration key; ops apply by phase, so one call can hold a whole conversation. */
  ingest: (integrationKey: string, ops: IngestOp[]) => Promise<{ status: number; body: IngestBatchResponse }>
  /** The integration key's off list, `GET /api/ingest/v1/containers/off`. */
  offContainers: (integrationKey: string) => Promise<{ status: number; body: IngestOffContainersResponse }>
  /** Calls a workspace route, `/api/v1/workspaces/<workspaceId><path>`, with a personal key. */
  query: <T = any>(
    personalKey: string,
    method: "GET" | "POST" | "PATCH",
    workspaceId: string,
    path: string,
    body?: unknown
  ) => Promise<{ status: number; body: T }>
  stop: () => Promise<void>
}

/** The composed service with stub AI (or the parts given) on a migrated database of its own, listening on `port` or an ephemeral one. */
export async function startMemoryTestApp(
  label: string,
  options: {
    now?: () => Date
    ai?: MemoryAIParts
    connect?: ConnectConfig
    databaseUrl?: string
    port?: number
    queryRateLimitMax?: number
  } = {}
): Promise<MemoryTestApp> {
  const db = await createTestDatabase(label, options.databaseUrl)
  const listenPool = createDatabasePool(db.connectionString, { max: 2, idleTimeoutMillis: 60000 })
  const memory = composeMemory({
    pool: db.pool,
    listenPool,
    ai: options.ai ?? createStubAIParts(),
    now: options.now,
    connect: options.connect,
    queryRateLimitMax: options.queryRateLimitMax,
  })
  let server: Server | null = null
  const stop = async () => {
    const listening = server
    if (listening) {
      // An idle keep-alive connection otherwise holds `close` open until the hook times out.
      listening.closeAllConnections()
      await new Promise<void>((resolve) => listening.close(() => resolve()))
    }
    await memory.stop()
    await listenPool.end()
    await db.cleanup()
  }
  try {
    await memory.start()
    server = await new Promise<Server>((resolve) => {
      const started = memory.app.listen(options.port ?? 0, () => resolve(started))
    })
  } catch (error) {
    await stop()
    throw error
  }
  const { port } = server.address() as AddressInfo
  const baseUrl = `http://127.0.0.1:${port}`

  return {
    db,
    memory,
    baseUrl,
    createWorkspace: () => memory.keys.createWorkspace({ source: "slack" }),
    integrationKeyFor: async (workspaceId, source) => {
      const value = INTEGRATION_KEY_PREFIX + randomBytes(32).toString("base64url")
      await IntegrationKeyRepository.insert(db.pool, {
        id: integrationKeyId(),
        workspaceId,
        source,
        keyPrefix: splitKeyPrefix(value, INTEGRATION_KEY_PREFIX),
        keyHash: hashApiKey(value),
      })
      return value
    },
    seedUser: async (params) => {
      const userId = mintUserId()
      await db.pool.query(sql`
        INSERT INTO users (id, workspace_id, name) VALUES (${userId}, ${params.workspaceId}, ${params.name})
      `)
      await db.pool.query(sql`
        INSERT INTO ingest_users (workspace_id, user_id, source, external_version, guest, external, deactivated_at)
        VALUES (
          ${params.workspaceId}, ${userId}, 'slack', 1, ${params.guest ?? false}, ${params.external ?? false},
          ${params.deactivated ? new Date() : null}
        )
      `)
      if (params.externalUserId) {
        await db.pool.query(sql`
          INSERT INTO user_external_identities (workspace_id, provider, external_team_id, external_user_id, user_id)
          VALUES (${params.workspaceId}, 'slack', ${SYNTHETIC_TEAM_ID}, ${params.externalUserId}, ${userId})
        `)
      }
      return userId
    },
    personalKeyFor: async (workspaceId, userId) =>
      (await memory.keys.createPersonalKey({ workspaceId, user: userId, createdVia: "setup" })).personalKey,
    ingest: async (integrationKey, ops) => {
      const response = await fetch(`${baseUrl}/api/ingest/v1/batch`, {
        method: "POST",
        headers: { authorization: `Bearer ${integrationKey}`, "content-type": "application/json" },
        body: JSON.stringify({ ops }),
      })
      return { status: response.status, body: (await response.json()) as IngestBatchResponse }
    },
    offContainers: async (integrationKey) => {
      const response = await fetch(`${baseUrl}/api/ingest/v1/containers/off`, {
        headers: { authorization: `Bearer ${integrationKey}` },
      })
      return { status: response.status, body: (await response.json()) as IngestOffContainersResponse }
    },
    query: async (personalKey, method, workspaceId, path, body) => {
      const response = await fetch(`${baseUrl}/api/v1/workspaces/${workspaceId}${path}`, {
        method,
        headers: { authorization: `Bearer ${personalKey}`, "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
      return { status: response.status, body: await response.json() }
    },
    stop,
  }
}
