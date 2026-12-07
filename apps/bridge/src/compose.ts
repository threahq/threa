import type { Express } from "express"
import type { Pool } from "pg"
import {
  CleanupWorker,
  QueueManager,
  QueueRepository,
  QueueRetentionWorker,
  QueueTiers,
  runMigrations,
  ScheduleManager,
  TokenPoolRepository,
} from "@threahq/backend-common"
import { createApp } from "./app"
import type { SlackAppConfig } from "./config"
import { BRIDGE_MIGRATION_DIRS } from "./db/migrations"
import { createMemberSnapshotsWorker, createSlackEventWorker } from "./events/worker"
import { BridgeJobQueues, type BridgeJobDataMap } from "./jobs"
import { ChannelMirror } from "./mirror/channels"
import { InstallationMirror } from "./mirror/installation"
import { ChannelRemovals } from "./mirror/removals"
import { UserMirror } from "./mirror/users"
import { SlackEventNormalizer } from "./normalize/events"
import { IngestPlanner } from "./normalize/plan"
import { SlackOAuthService } from "./oauth/service"
import { Reconciler } from "./reconcile/reconciler"
import { SlackClient } from "./slack/client"
import type { ChannelAllowlist } from "./slack/allowlist"
import { MethodLimiter } from "./slack/limiter"
import { PlanDelivery } from "./target/deliver"
import type { IngestTarget } from "./target/target"

const RECONCILE_INTERVAL_SECONDS = 600

export interface ComposeBridgeDeps {
  pool: Pool
  slack: SlackAppConfig
  channelAllowlist: ChannelAllowlist
  target: IngestTarget
  /** This service's public origin: the OAuth redirect and the cookie scheme follow it. */
  publicUrl: string
  /** Memory's public origin, which a `memory connect` finish page must have; null turns `/slack/connect` off. */
  memoryPublicUrl: string | null
  /** Slack's API origin; only tests set it, to a fake. */
  slackBaseUrl?: string
}

export interface ComposedBridge {
  app: Express
  queue: QueueManager<BridgeJobDataMap>
  reconciler: Reconciler
  /** Migrates, takes the conversations off the allowlist out of memory, then starts the queue, the reconcile cron and queue retention. */
  start: () => Promise<void>
  stop: () => Promise<void>
}

export function composeBridge(deps: ComposeBridgeDeps): ComposedBridge {
  const { pool, slack, target, channelAllowlist } = deps
  const tenantId = slack.tenantId

  // Events on up to four tokens, history work on one. A token still runs the jobs it claimed side by side, so two
  // history walks can overlap; their cursor writes are compare-and-set.
  // 5 s doubling to the 5-minute cap: twelve event retries span about 35 minutes, longer than a memory redeploy.
  const queue = new QueueManager<BridgeJobDataMap>({
    pool,
    queueRepository: QueueRepository,
    tokenPoolRepository: TokenPoolRepository,
    pollIntervalMs: 500,
    baseBackoffMs: 5_000,
    tiers: { [QueueTiers.LIGHT]: { maxActiveTokens: 4 }, [QueueTiers.HEAVY]: { maxActiveTokens: 1 } },
  })

  const slackClient = new SlackClient({ baseUrl: deps.slackBaseUrl, limiter: new MethodLimiter() })
  const users = new UserMirror({ pool, slack: slackClient, tenantId })
  const channels = new ChannelMirror({ pool, slack: slackClient, tenantId })
  const installation = new InstallationMirror({ pool, slack: slackClient, tenantId })
  const planner = new IngestPlanner({ users, channels, installation, channelAllowlist })
  const delivery = new PlanDelivery({ pool, tenantId, target, planner, users, channels })
  const removals = new ChannelRemovals({ pool, tenantId, channelAllowlist, delivery })
  const workerDeps = { pool, tenantId, tokenSecret: slack.tokenSecret, planner, delivery }
  const reconciler = new Reconciler({
    ...workerDeps,
    slack: slackClient,
    users,
    channels,
    target,
    channelAllowlist,
    removals,
  })
  const heavy = { tier: QueueTiers.HEAVY, maxRetries: 5 }

  const events = createSlackEventWorker({
    ...workerDeps,
    normalizer: new SlackEventNormalizer({ planner, channelAllowlist }),
  })
  queue.registerHandler(BridgeJobQueues.SLACK_EVENT, events.handle, {
    tier: QueueTiers.LIGHT,
    maxRetries: 12,
    hooks: { onDLQ: events.onDLQ },
  })
  queue.registerHandler(BridgeJobQueues.SLACK_MEMBER_SNAPSHOTS, createMemberSnapshotsWorker(workerDeps), heavy)
  queue.registerHandler(BridgeJobQueues.SLACK_RECONCILE, () => reconciler.reconcile(), heavy)
  queue.registerHandler(BridgeJobQueues.SLACK_BACKFILL, (job) => reconciler.backfill(job.data.slackUserId), heavy)

  const scheduleManager = new ScheduleManager(pool, { lookaheadSeconds: 60, intervalMs: 10000, batchSize: 100 })
  const cleanupWorker = new CleanupWorker(pool, { intervalMs: 300000, expiredThresholdMs: 300000 })
  const queueRetentionWorker = new QueueRetentionWorker(pool)

  const start = async () => {
    await runMigrations(pool, BRIDGE_MIGRATION_DIRS)
    await removals.run()
    queue.start()
    await queue.schedule(
      BridgeJobQueues.SLACK_RECONCILE,
      RECONCILE_INTERVAL_SECONDS,
      { workspaceId: tenantId },
      tenantId
    )
    scheduleManager.start()
    cleanupWorker.start()
    queueRetentionWorker.start()
  }

  const stop = async () => {
    await queueRetentionWorker.stop()
    await cleanupWorker.stop()
    await scheduleManager.stop()
    await queue.stop()
  }

  return {
    app: createApp({
      pool,
      queue,
      signingSecret: slack.signingSecret,
      tenantId,
      channelAllowlist,
      publicUrl: deps.publicUrl,
      oauth: new SlackOAuthService({
        pool,
        slack: slackClient,
        config: slack,
        publicUrl: deps.publicUrl,
        target,
        reconciler,
        memoryPublicUrl: deps.memoryPublicUrl,
      }),
    }),
    queue,
    reconciler,
    start,
    stop,
  }
}
