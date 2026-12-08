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

/** Slack's request headers for `body`, signed as Slack signs them; `timestamp` defaults to now, in seconds. */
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
  /** POSTs `body` to `/slack/events` with `headers`, signed for `body` unless given. */
  postEvent: (body: string, headers?: Record<string, string>) => Promise<Response>
  stop: () => Promise<void>
}

/** An empty database of its own, migrated with the bridge's schema. */
export async function createBridgeTestDatabase(label: string): Promise<TestDatabase> {
  const db = await createTestDatabase({ baseUrl: process.env.TEST_DATABASE_URL ?? DEFAULT_TEST_DATABASE_URL, label })
  try {
    await runMigrations(db.pool, BRIDGE_MIGRATION_DIRS)
  } catch (error) {
    await db.cleanup()
    throw error
  }
  return db
}

export interface BridgeTestAppOptions {
  /** Where accepted events are delivered; unset, any delivery throws. */
  target?: IngestTarget
  slackBaseUrl?: string
  /** The bridge's public origin; its scheme decides the OAuth cookie's name. */
  publicUrl?: string
  /** Memory's public origin for `memory connect` sign-ins; unset, `/slack/connect` is off. */
  memoryPublicUrl?: string
  /** The port to listen on; an ephemeral one when unset. */
  port?: number
  /** False leaves the queue stopped, so received events stay `received`. */
  runQueue?: boolean
  /** Unset, every conversation may be read, as without `SLACK_CHANNEL_ALLOWLIST`. */
  channelAllowlist?: ChannelAllowlist
  /** Set, the bridge runs in Socket Mode with this app-level token and no signing secret. */
  appToken?: string
}

const noTarget = async (): Promise<never> => {
  throw new Error("This test app has no ingest target")
}
const unreachableTarget: IngestTarget = { deliver: noTarget, vouch: noTarget, listOffContainers: noTarget }

/** The composed bridge on a migrated database of its own, listening on an ephemeral port, its queue started. */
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
      // Tests run the reconciler directly; a cron pass in the background would add Slack calls and batches to theirs.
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
