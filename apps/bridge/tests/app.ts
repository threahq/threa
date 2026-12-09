import { createHmac } from "node:crypto"
import type { Server } from "node:http"
import type { AddressInfo } from "node:net"
import { runMigrations, sql } from "@threahq/backend-common"
import { createTestDatabase, type TestDatabase } from "@threahq/backend-common/test-database"
import { composeBridge, type ComposedBridge } from "../src/compose"
import type { SlackAppConfig } from "../src/config"
import { BRIDGE_MIGRATION_DIRS } from "../src/db/migrations"
import { ChannelAllowlist } from "../src/slack/allowlist"
import type { IngestTarget } from "../src/target/target"

const DEFAULT_TEST_DATABASE_URL = "postgresql://threa:threa@localhost:5455/threa_bridge_test"

export const SYNTHETIC_TENANT_ID = "T0SYNTH00"
export const SYNTHETIC_PUBLIC_URL = "http://localhost:3031"

export const SYNTHETIC_SLACK = {
  tenantId: SYNTHETIC_TENANT_ID,
  clientId: "synthetic-client-id",
  clientSecret: "synthetic-client-secret",
  signingSecret: "synthetic-signing-secret",
  appToken: null,
  tokenSecret: "synthetic-token-secret-of-32-chars!",
} satisfies SlackAppConfig

export function slackHeaders(
  body: string,
  options: { timestamp?: number; signingSecret?: string } = {}
): Record<string, string> {
  const timestamp = `${options.timestamp ?? Math.floor(Date.now() / 1000)}`
  const digest = createHmac("sha256", options.signingSecret ?? SYNTHETIC_SLACK.signingSecret)
    .update(`v0:${timestamp}:${body}`)
    .digest("hex")
  return {
    "content-type": "application/json",
    "x-slack-request-timestamp": timestamp,
    "x-slack-signature": `v0=${digest}`,
  }
}

export interface BridgeTestApp {
  db: TestDatabase
  bridge: ComposedBridge
  baseUrl: string
  postEvent: (body: string, headers?: Record<string, string>) => Promise<Response>
  stop: () => Promise<void>
}

export async function createBridgeTestDatabase(
  label: string,
  migrationDirs: readonly string[] = BRIDGE_MIGRATION_DIRS
): Promise<TestDatabase> {
  const db = await createTestDatabase({ baseUrl: process.env.TEST_DATABASE_URL ?? DEFAULT_TEST_DATABASE_URL, label })
  try {
    await runMigrations(db.pool, migrationDirs)
  } catch (error) {
    await db.cleanup()
    throw error
  }
  return db
}

export interface BridgeTestAppOptions {
  target?: IngestTarget
  slackBaseUrl?: string
  publicUrl?: string
  memoryPublicUrl?: string
  port?: number
  runQueue?: boolean
  channelAllowlist?: ChannelAllowlist
  appToken?: string
}

const noTarget = async (): Promise<never> => {
  throw new Error("This test app has no ingest target")
}
const unreachableTarget: IngestTarget = { deliver: noTarget, vouch: noTarget, listOffContainers: noTarget }

export async function startBridgeTestApp(label: string, options: BridgeTestAppOptions = {}): Promise<BridgeTestApp> {
  const db = await createBridgeTestDatabase(label)
  const bridge = composeBridge({
    pool: db.pool,
    slack: options.appToken ? { ...SYNTHETIC_SLACK, signingSecret: null, appToken: options.appToken } : SYNTHETIC_SLACK,
    channelAllowlist: options.channelAllowlist ?? new ChannelAllowlist(null),
    target: options.target ?? unreachableTarget,
    publicUrl: options.publicUrl ?? SYNTHETIC_PUBLIC_URL,
    memoryPublicUrl: options.memoryPublicUrl ?? null,
    slackBaseUrl: options.slackBaseUrl,
  })
  let server: Server | null = null
  const stop = async () => {
    const listening = server
    if (listening) await new Promise<void>((resolve) => listening.close(() => resolve()))
    await bridge.stop()
    await db.cleanup()
  }
  try {
    if (options.runQueue !== false) {
      await bridge.start()
      await db.pool.query(sql`UPDATE cron_schedules SET enabled = false WHERE workspace_id = ${SYNTHETIC_TENANT_ID}`)
    }
    server = await new Promise<Server>((resolve) => {
      const started = bridge.app.listen(options.port ?? 0, () => resolve(started))
    })
  } catch (error) {
    await stop()
    throw error
  }
  const { port } = server.address() as AddressInfo
  const baseUrl = `http://127.0.0.1:${port}`

  return {
    db,
    bridge,
    baseUrl,
    postEvent: (body, headers) =>
      fetch(`${baseUrl}/slack/events`, { method: "POST", headers: headers ?? slackHeaders(body), body }),
    stop,
  }
}
