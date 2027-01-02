import { createHash, randomBytes } from "node:crypto"
import type { Pool, PoolClient } from "pg"
import {
  PUSH_PROVIDER_OUTCOMES,
  PUSH_RECEIPT_STAGES,
  PUSH_RECEIPT_SW_VERSION,
  type PushReceiptStage,
  type PushReceiptSuppressionReason,
  type PushTestProgress,
  type PushTestResponse,
  type UserPreferences,
} from "@threahq/types"
import * as webpush from "web-push"
import { withTransaction, withClient, type Querier } from "../../db"
import { PushSubscriptionRepository, type PushSubscription, type InsertPushSubscriptionParams } from "./repository"
import {
  PushDeliveryRepository,
  PUSH_DELIVERY_STATUSES,
  type StartedPushDelivery,
  type DurablePushKind,
  type TerminalPushDeliveryStatus,
} from "./delivery-repository"
import {
  decideSettlement,
  PUSH_INFRASTRUCTURE_FAILURE,
  PUSH_MAX_ABANDONED_CLAIMS,
  type ProviderAttemptResult,
} from "./retry-policy"
import { UserSessionRepository, type UserSession } from "./session-repository"
import { PushReceiptRepository, PUSH_RECEIPT_SCOPES, type LivePushReceipt } from "./receipt-repository"
import {
  PrefNotificationLevels,
  ActivityTypes,
  isMentionActivityType,
  StreamTypes,
  PRESENCE_INTERACTION_WINDOW_MS,
  ACTIVE_SESSION_WINDOW_MS,
  E2E_PLACEHOLDER_CONTENT_MARKDOWN,
  ENCRYPTED_MESSAGE_PREVIEW_LABEL,
  stripMarkdownToInline,
  type StreamType,
} from "@threahq/types"
import { toEmoji } from "../emoji"
import { logger } from "../../lib/logger"
import { HttpError, safeErrorCode } from "../../lib/errors"
import { pushDeliveryId } from "../../lib/id"
import {
  PUSH_SEND_KINDS,
  PUSH_SUPPRESSION_REASONS,
  INVALID_REGISTRATION_RESULT,
  classifyProviderResult,
  providerFamily,
  retryAfterMs,
  type ProviderResult,
  type PushSendKind,
  type PushSuppressionReason,
} from "./outcome"
import { PUSH_RECEIPT_RESULTS, type PushTelemetry } from "./telemetry"
import type {
  ActivityCreatedOutboxPayload,
  SavedReminderFiredOutboxPayload,
  E2eRewrapNudgeOutboxPayload,
  CallInvitationCreatedOutboxPayload,
  CallInvitationSettledOutboxPayload,
} from "../../lib/outbox"
import {
  QueueRepository,
  withSystemScope,
  type InsertQueueMessageParams,
  type QueueClaim,
} from "@threahq/backend-common"
import { JobQueues, type PushDeliverJobData, type PushSessionExpiredJobData } from "../../lib/queue"
import type { ActivityPushInvalidReason, ActivityPushResolution } from "../activity"
import type { FiredReminderSource } from "../saved-messages"
import { REWRAP_WEBPUSH_REEMIT_MS } from "../enclave-runtimes"

const MAX_SUBSCRIPTIONS_PER_USER = 10

const WEBPUSH_TIMEOUT_MS = 10_000

async function sendToDevice(
  sub: Pick<PushSubscription, "endpoint" | "p256dh" | "auth">,
  payload: string,
  options: PushDeliveryOptions
): Promise<ProviderAttemptResult> {
  try {
    webpush.encrypt(sub.p256dh, sub.auth, payload, webpush.supportedContentEncodings.AES_128_GCM)
  } catch {
    return { ...INVALID_REGISTRATION_RESULT, retryAfterMs: null }
  }
  const [settled] = await Promise.allSettled([
    webpush.sendNotification({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, payload, {
      timeout: WEBPUSH_TIMEOUT_MS,
      TTL: options.ttlSeconds,
      urgency: options.urgency,
      ...(options.topic ? { topic: options.topic } : {}),
    }),
  ])
  return { ...classifyProviderResult(settled), retryAfterMs: retryAfterMs(settled, Date.now()) }
}

const MESSAGE_PUSH_TTL_SECONDS = 24 * 60 * 60

const SESSION_EXPIRED_TTL_SECONDS = 7 * 24 * 60 * 60

const TEST_PUSH_TTL_SECONDS = 60

const CALL_RING_TTL_SECONDS = 45

interface PushDeliveryOptions {
  ttlSeconds: number
  urgency: "very-low" | "low" | "normal" | "high"
  topic?: string
}

function pushTopic(prefixedId: string, kindSuffix = ""): string {
  return prefixedId.slice(prefixedId.indexOf("_") + 1) + kindSuffix
}

export function streamPushTopic(workspaceId: string, streamId: string, kindSuffix = ""): string {
  return createHash("sha256").update(`${workspaceId}/${streamId}${kindSuffix}`).digest("base64url").slice(0, 32)
}

const CURRENTLY_FOCUSED_WINDOW_MS = 60_000

const RECENT_INTERACTION_WINDOW_MS = PRESENCE_INTERACTION_WINDOW_MS

export const SESSION_EXPIRY_WINDOW_MS = 30 * 24 * 60 * 60 * 1_000

const PUSH_DELIVERY_RETENTION_MS = 7 * 24 * 60 * 60 * 1_000
const RETENTION_BATCH_SIZE = 500
const RETENTION_MAX_BATCHES = 20

const PUSH_SEND_CLAIM_MS = 60_000

const DELIVERY_RECEIPT_GRACE_MS = 10 * 60 * 1_000

const TEST_RECEIPT_CAPABILITY_MS = 10 * 60 * 1_000

const TEST_RECEIPT_RETENTION_MS = 24 * 60 * 60 * 1_000

const SESSION_EXPIRED_NOTICE_BUCKET_MS = 24 * 60 * 60 * 1_000

export interface PushSourceEvent {
  id: bigint
  createdAt: Date
}

export type PushPreferences = Pick<
  UserPreferences,
  | "notificationLevel"
  | "pushActions"
  | "pushReminderMinutes"
  | "pushQuickReaction"
  | "quietOutsideWorkingHours"
  | "workSchedule"
  | "timezone"
>

interface CrossFeatureLookups {
  isWorkspaceMember: (workspaceId: string, userId: string) => Promise<boolean>
  getUserPushPreferences: (workspaceId: string, userId: string) => Promise<PushPreferences>
  isNotificationPaused: (workspaceId: string, userId: string) => Promise<boolean>
  isOutsideWorkingHours: (
    workspaceId: string,
    userId: string,
    prefs: Pick<PushPreferences, "workSchedule" | "timezone">,
    at: Date
  ) => Promise<boolean>
  getStreamType: (workspaceId: string, streamId: string) => Promise<StreamType | null>
  getWorkosUserId: (workspaceId: string, userId: string) => Promise<string | null>
  resolveActivityPush: (params: {
    workspaceId: string
    userId: string
    activityId: string
    plannedStreamId: string | null
  }) => Promise<ActivityPushResolution>
  resolveFiredReminder: (params: {
    workspaceId: string
    userId: string
    savedId: string
    reminderGeneration: number
  }) => Promise<FiredReminderSource | null>
  isRewrapOutstanding: (params: { workspaceId: string; rootStreamId: string; ownerUserId: string }) => Promise<boolean>
  findAnalyticsConsentGrant: (db: Querier, workspaceId: string, userId: string) => Promise<string | null>
  isE2eRootedStream: (db: Querier, workspaceId: string, streamId: string) => Promise<boolean>
}

interface PushServiceDeps {
  pool: Pool
  vapidConfig: {
    publicKey: string
    privateKey: string
    subject: string
  } | null
  lookups: CrossFeatureLookups
  telemetry: PushTelemetry
}

interface DeviceSendResult extends ProviderResult {
  subscription: PushSubscription
}

export function resolvePushPreview(contentMarkdown: string | null | undefined): string | null {
  if (contentMarkdown === E2E_PLACEHOLDER_CONTENT_MARKDOWN) return ENCRYPTED_MESSAGE_PREVIEW_LABEL
  if (contentMarkdown == null) return null
  return stripMarkdownToInline(contentMarkdown, toEmoji).slice(0, 200)
}

export class PushService {
  private readonly pool: Pool
  private readonly vapidPublicKey: string
  private readonly canSend: boolean
  private readonly lookups: CrossFeatureLookups
  private readonly telemetry: PushTelemetry

  constructor(deps: PushServiceDeps) {
    this.pool = deps.pool
    this.lookups = deps.lookups
    this.telemetry = deps.telemetry

    if (deps.vapidConfig) {
      webpush.setVapidDetails(deps.vapidConfig.subject, deps.vapidConfig.publicKey, deps.vapidConfig.privateKey)
      this.vapidPublicKey = deps.vapidConfig.publicKey
      this.canSend = true
    } else {
      this.vapidPublicKey = ""
      this.canSend = false
    }
  }

  isEnabled(): boolean {
    return this.canSend
  }

  getVapidPublicKey(): string {
    return this.vapidPublicKey
  }

  async subscribe(params: InsertPushSubscriptionParams): Promise<PushSubscription> {
    return withTransaction(this.pool, async (client) => {
      const count = await PushSubscriptionRepository.countByUserForUpdate(client, params.workspaceId, params.userId)
      if (count >= MAX_SUBSCRIPTIONS_PER_USER) {
        const isReRegister = await PushSubscriptionRepository.existsByEndpoint(
          client,
          params.workspaceId,
          params.userId,
          params.endpoint
        )
        if (!isReRegister) {
          await PushSubscriptionRepository.deleteOldestByUser(client, params.workspaceId, params.userId)
        }
      }
      return PushSubscriptionRepository.insert(client, params)
    })
  }

  async unsubscribe(workspaceId: string, userId: string, endpoint: string): Promise<boolean> {
    return PushSubscriptionRepository.deleteByEndpoint(this.pool, workspaceId, userId, endpoint)
  }

  async unsubscribeAllWorkspaces(endpoint: string, workosUserId: string): Promise<number> {
    return PushSubscriptionRepository.deleteByEndpointForUser(this.pool, endpoint, workosUserId)
  }

  async deliverTestPush(workspaceId: string, userId: string): Promise<PushTestResponse> {
    if (!this.canSend) {
      throw new HttpError("Push notifications are not enabled", { status: 503, code: "PUSH_DISABLED" })
    }

    const testId = pushDeliveryId()
    const subscriptions = await PushSubscriptionRepository.findByUserId(this.pool, workspaceId, userId)
    if (subscriptions.length === 0) {
      this.telemetry.recordSuppressed(PUSH_SEND_KINDS.TEST, PUSH_SUPPRESSION_REASONS.NO_SUBSCRIPTIONS)
      return { testId, attempted: 0, accepted: 0, failed: 0, delivered: 0, devices: [], progress: null }
    }

    const { tokens, progress } = await this.armTestReceipts(workspaceId, userId, testId, subscriptions)
    const sentAt = Date.now()
    const results = await this.sendAndEvictStale(
      workspaceId,
      subscriptions,
      (subscription) => {
        const token = tokens.get(subscription.id)
        return JSON.stringify({
          data: { kind: "test" as const, workspaceId, sentAt },
          ...(token ? { receipt: { token } } : {}),
        })
      },
      { ttlSeconds: TEST_PUSH_TTL_SECONDS, urgency: "high" },
      PUSH_SEND_KINDS.TEST
    )

    let storedProgress = progress
    if (progress) {
      try {
        await PushReceiptRepository.recordTestProviderOutcomes(this.pool, {
          workspaceId,
          testId,
          results: results.map((r) => ({
            subscriptionId: r.subscription.id,
            outcome: r.outcome,
            statusCode: r.statusCode,
          })),
        })
      } catch (err) {
        logger.warn({ errorCode: safeErrorCode(err) }, "Failed to store push test provider outcomes")
        storedProgress = null
      }
    }

    const accepted = results.filter((r) => r.outcome === PUSH_PROVIDER_OUTCOMES.ACCEPTED).length
    return {
      testId,
      attempted: results.length,
      accepted,
      failed: results.length - accepted,
      delivered: accepted,
      devices: results.map(({ subscription, outcome, statusCode }) => ({
        subscriptionId: subscription.id,
        deviceKey: subscription.deviceKey,
        userAgent: subscription.userAgent,
        outcome,
        statusCode,
      })),
      progress: storedProgress,
    }
  }

  async getTestProgress(workspaceId: string, userId: string, testId: string): Promise<PushTestProgress> {
    const found = await PushReceiptRepository.findTestProgress(this.pool, { workspaceId, userId, testId })
    if (!found) throw new HttpError("Push test not found", { status: 404, code: "PUSH_TEST_NOT_FOUND" })
    return { testId, expiresAt: found.expiresAt.toISOString(), devices: found.devices }
  }

  async recordReceipt(params: {
    workspaceId: string
    token: string
    stage: PushReceiptStage
    reason: PushReceiptSuppressionReason | null
  }): Promise<void> {
    const { workspaceId } = params
    const tokenHash = sha256Hex(params.token)
    const result = await withTransaction(this.pool, async (client) => {
      const receipt = await PushReceiptRepository.findLive(client, { workspaceId, tokenHash })
      if (!receipt) return PUSH_RECEIPT_RESULTS.UNMATCHED

      if (
        receipt.scope === PUSH_RECEIPT_SCOPES.DELIVERY &&
        !(await this.deliveryReceiptAllowed(client, workspaceId, receipt))
      ) {
        await PushReceiptRepository.revoke(client, { workspaceId, id: receipt.id, tokenHash })
        return PUSH_RECEIPT_RESULTS.REVOKED
      }

      await PushReceiptRepository.recordStage(client, {
        workspaceId,
        tokenHash,
        stage: params.stage,
        reason: params.stage === PUSH_RECEIPT_STAGES.SUPPRESSED ? params.reason : null,
      })
      return PUSH_RECEIPT_RESULTS.RECORDED
    })
    this.telemetry.recordReceipt(result)
  }

  async upsertSession(params: {
    workspaceId: string
    userId: string
    deviceKey: string
    focused?: boolean
    interacted?: boolean
  }): Promise<UserSession> {
    return UserSessionRepository.upsert(this.pool, params)
  }

  async upsertSessionsBatch(
    entries: Array<{ workspaceId: string; userId: string; deviceKey: string }>,
    options?: { focused?: boolean; interacted?: boolean }
  ): Promise<void> {
    return UserSessionRepository.upsertBatch(this.pool, entries, options)
  }

  async cleanupStaleSessions(olderThanMs: number): Promise<number> {
    return UserSessionRepository.cleanupStale(this.pool, olderThanMs)
  }

  async planActivityPush(event: PushSourceEvent, payload: ActivityCreatedOutboxPayload): Promise<void> {
    const kind = PUSH_SEND_KINDS.ACTIVITY
    if (!this.canSend) return this.suppress(kind, PUSH_SUPPRESSION_REASONS.PUSH_DISABLED)

    const { workspaceId, targetUserId, activity } = payload

    if (activity.isSelf) return this.suppress(kind, PUSH_SUPPRESSION_REASONS.SELF)

    if (activity.activityType === ActivityTypes.MEMBER_ADDED) {
      return this.suppress(kind, PUSH_SUPPRESSION_REASONS.MEMBER_ADDED)
    }

    if (activity.activityType === ActivityTypes.SAVED_REMINDER) {
      return this.suppress(kind, PUSH_SUPPRESSION_REASONS.NOT_PUSHABLE)
    }

    const recipient = await this.checkRecipient(workspaceId, targetUserId, {
      activityType: activity.activityType,
      streamId: activity.streamId,
    })
    if (!recipient.eligible) return this.suppress(kind, recipient.reason)

    await this.planDevices({
      kind,
      workspaceId,
      userId: targetUserId,
      event,
      sourceId: activity.id,
      sourceGeneration: null,
      sourceStreamId: activity.streamId,
    })
  }

  async planSavedReminderPush(event: PushSourceEvent, payload: SavedReminderFiredOutboxPayload): Promise<void> {
    const kind = PUSH_SEND_KINDS.SAVED_REMINDER
    if (!this.canSend) return this.suppress(kind, PUSH_SUPPRESSION_REASONS.PUSH_DISABLED)

    if (payload.reminderGeneration === undefined) return this.deliverLegacySavedReminder(event, payload)

    const recipient = await this.checkRecipient(payload.workspaceId, payload.targetUserId, null)
    if (!recipient.eligible) return this.suppress(kind, recipient.reason)

    await this.planDevices({
      kind,
      workspaceId: payload.workspaceId,
      userId: payload.targetUserId,
      event,
      sourceId: payload.savedId,
      sourceGeneration: payload.reminderGeneration,
      sourceStreamId: null,
    })
  }

  async planRewrapNudgePush(event: PushSourceEvent, payload: E2eRewrapNudgeOutboxPayload): Promise<void> {
    const kind = PUSH_SEND_KINDS.REWRAP_NUDGE
    if (!this.canSend) return this.suppress(kind, PUSH_SUPPRESSION_REASONS.PUSH_DISABLED)

    const recipient = await this.checkRecipient(payload.workspaceId, payload.targetUserId, null)
    if (!recipient.eligible) return this.suppress(kind, recipient.reason)

    await this.planDevices({
      kind,
      workspaceId: payload.workspaceId,
      userId: payload.targetUserId,
      event,
      sourceId: payload.rootStreamId,
      sourceGeneration: null,
      sourceStreamId: null,
    })
  }

  async attemptDelivery(job: PushDeliverJob): Promise<void> {
    const { data, claim } = job
    const { workspaceId, deliveryId, attempt } = data
    if (job.id !== deliverJobId(data)) return

    const started = await this.whileOwned(claim, async (client) => {
      const row = await PushDeliveryRepository.startAttempt(client, { workspaceId, deliveryId, attempt })
      if (!row) return null
      if (abandonedClaims(job) >= PUSH_MAX_ABANDONED_CLAIMS) {
        logger.warn({ kind: row.kind }, "Push delivery failed after repeated abandoned claims")
        await this.settleUnsent(client, row, PUSH_DELIVERY_STATUSES.FAILED, PUSH_INFRASTRUCTURE_FAILURE)
        return null
      }
      return row
    })
    if (!started) return

    const prepared = await this.prepareAttempt(started, data)
    if (!prepared.send) {
      this.suppress(started.kind, prepared.reason)
      return this.whileOwned(claim, (client) => this.settleUnsent(client, started, prepared.status, prepared.reason))
    }

    const { receiptToken, claimedUntil } = await this.armAndRecordSend(claim, started, prepared)

    const ttlSeconds = sendableTtlSeconds(started.expiresAt, prepared.deadline, Date.now())
    if (ttlSeconds === null) {
      this.suppress(started.kind, PUSH_SUPPRESSION_REASONS.EXPIRED)
      return this.whileOwned(claim, (client) =>
        this.settleUnsent(client, started, PUSH_DELIVERY_STATUSES.EXPIRED, PUSH_SUPPRESSION_REASONS.EXPIRED)
      )
    }

    const payload = JSON.stringify({
      data: prepared.data,
      ...(receiptToken ? { receipt: { token: receiptToken } } : {}),
    })
    if (claimedUntil.getTime() <= Date.now() + WEBPUSH_TIMEOUT_MS) throw new PushClaimLostError()
    const result = await sendToDevice(prepared.subscription, payload, {
      ttlSeconds,
      urgency: "high",
      topic: prepared.topic,
    })
    this.telemetry.recordSendOutcome({
      ...result,
      kind: started.kind,
      provider: providerFamily(prepared.subscription.endpoint),
    })

    const settlement = decideSettlement({
      result,
      attemptsBefore: started.attempts,
      nowMs: Date.now(),
      deadline: prepared.deadline,
    })
    await this.whileOwned(claim, async (client) => {
      const settled = await PushDeliveryRepository.settle(client, {
        workspaceId,
        deliveryId,
        version: started.version,
        settlement,
      })
      if (!settled) return
      if (settlement.kind === "retry") {
        await QueueRepository.batchInsert(client, [
          deliverJob(
            {
              workspaceId,
              deliveryId,
              attempt: settled.attempts,
              sourceStreamId: data.sourceStreamId,
              abandonedClaims: abandonedClaims(job),
            },
            settlement.nextAttemptAt
          ),
        ])
      }
      if (settled.status === PUSH_DELIVERY_STATUSES.REGISTRATION_GONE) {
        await PushSubscriptionRepository.deleteByIdsAtGeneration(client, workspaceId, [
          { id: started.subscriptionId, generation: started.subscriptionGeneration },
        ])
      }
    })
  }

  async recoverDeadLetteredAttempt(db: Querier, job: { id: string; data: PushDeliverJobData }): Promise<void> {
    const { workspaceId, deliveryId, attempt } = job.data
    if (job.id !== deliverJobId(job.data)) return
    const message = await QueueRepository.getById(db, job.id)
    if (!message?.dlqAt) return
    const failed = await PushDeliveryRepository.failDeadLettered(db, {
      workspaceId,
      deliveryId,
      attempt,
      reason: PUSH_INFRASTRUCTURE_FAILURE,
    })
    if (failed) logger.warn("Push delivery failed after its job was dead-lettered")
  }

  async deliverSessionExpired(data: PushSessionExpiredJobData): Promise<void> {
    if (!this.canSend) return
    const { workspaceId, subscriptionId, generation } = data
    const subscription = await PushSubscriptionRepository.findById(this.pool, workspaceId, subscriptionId)
    if (!subscription || subscription.generation !== generation) return

    const recentDeviceKeys = await this.recentDeviceKeys([subscription.deviceKey])
    if (isSessionLive(subscription, recentDeviceKeys)) return

    const pushPayload = JSON.stringify({ data: { action: "session_expired" as const, workspaceId } })
    const result = await sendToDevice(subscription, pushPayload, {
      ttlSeconds: SESSION_EXPIRED_TTL_SECONDS,
      urgency: "normal",
      topic: "session-expired",
    })
    this.telemetry.recordSendOutcome({
      ...result,
      kind: PUSH_SEND_KINDS.SESSION_EXPIRED,
      provider: providerFamily(subscription.endpoint),
    })

    try {
      await withSystemScope(() =>
        PushSubscriptionRepository.deleteStaleAtGeneration(this.pool, {
          workspaceId,
          id: subscriptionId,
          generation,
          staleForMs: SESSION_EXPIRY_WINDOW_MS,
        })
      )
    } catch (err) {
      logger.warn({ errorCode: safeErrorCode(err) }, "Failed to clean up push subscription for expired session")
    }
  }

  async cleanupExpiredReceipts(): Promise<number> {
    let deleted = 0
    for (let batch = 0; batch < RETENTION_MAX_BATCHES; batch++) {
      const count = await PushReceiptRepository.deleteExpired(this.pool, { limit: RETENTION_BATCH_SIZE })
      deleted += count
      if (count < RETENTION_BATCH_SIZE) break
    }
    return deleted
  }

  async cleanupExpiredDeliveries(): Promise<number> {
    const expiredBefore = new Date(Date.now() - PUSH_DELIVERY_RETENTION_MS)
    let deleted = 0
    for (let batch = 0; batch < RETENTION_MAX_BATCHES; batch++) {
      const count = await PushDeliveryRepository.deleteExpiredPlans(this.pool, {
        expiredBefore,
        limit: RETENTION_BATCH_SIZE,
      })
      deleted += count
      if (count < RETENTION_BATCH_SIZE) break
    }
    return deleted
  }

  private async deliverLegacySavedReminder(
    event: PushSourceEvent,
    payload: SavedReminderFiredOutboxPayload
  ): Promise<void> {
    const kind = PUSH_SEND_KINDS.SAVED_REMINDER
    const { workspaceId, targetUserId, savedId, messageId, streamId, saved } = payload

    const expiresAt = expiryFor(event)
    if (remainingSeconds(expiresAt, Date.now()) < 1) return this.suppress(kind, PUSH_SUPPRESSION_REASONS.EXPIRED)

    const recipient = await this.checkRecipient(workspaceId, targetUserId, null)
    if (!recipient.eligible) return this.suppress(kind, recipient.reason)

    const { active, expired } = await this.getTargetSubscriptions(workspaceId, targetUserId)
    if (expired.length > 0) await QueueRepository.batchInsert(this.pool, sessionExpiredJobs(workspaceId, expired))
    if (active.length === 0) return this.suppress(kind, noDevicesReason(expired))

    const ttlSeconds = remainingSeconds(expiresAt, Date.now())
    if (ttlSeconds < 1) return this.suppress(kind, PUSH_SUPPRESSION_REASONS.EXPIRED)

    const pushPayload = JSON.stringify({
      data: {
        kind: "saved_reminder",
        workspaceId,
        savedId,
        streamId,
        messageId,
        conversationId: saved.conversationId ?? undefined,
        streamName: saved.message?.streamName ?? null,
        contentPreview: resolvePushPreview(saved.message?.contentMarkdown) ?? saved.title,
        unavailableReason: saved.unavailableReason ?? null,
      },
    })
    await this.sendAndEvictStale(
      workspaceId,
      active,
      () => pushPayload,
      { ttlSeconds, urgency: "high", topic: pushTopic(savedId) },
      kind
    )
  }

  private async planDevices(params: {
    kind: DurablePushKind
    workspaceId: string
    userId: string
    event: PushSourceEvent
    sourceId: string
    sourceGeneration: number | null
    sourceStreamId: string | null
  }): Promise<void> {
    const { kind, workspaceId, userId, event } = params
    const expiresAt = expiryFor(event)
    if (Date.now() >= sendDeadline(kind, event.createdAt, expiresAt).getTime()) {
      return this.suppress(kind, PUSH_SUPPRESSION_REASONS.EXPIRED)
    }

    const { active, expired } = await this.getTargetSubscriptions(workspaceId, userId)
    if (active.length === 0) this.suppress(kind, noDevicesReason(expired))
    if (active.length === 0 && expired.length === 0) return

    await withTransaction(this.pool, async (client) => {
      const jobs = sessionExpiredJobs(workspaceId, expired)
      if (active.length > 0) {
        const plan = await PushDeliveryRepository.insertPlan(client, {
          workspaceId,
          userId,
          kind,
          sourceEventId: event.id,
          sourceId: params.sourceId,
          sourceGeneration: params.sourceGeneration,
          sourceCreatedAt: event.createdAt,
          expiresAt,
          subscriptions: active.map((s) => ({ id: s.id, generation: s.generation })),
        })
        for (const device of plan?.devices ?? []) {
          jobs.push(
            deliverJob(
              { workspaceId, deliveryId: device.id, attempt: 0, sourceStreamId: params.sourceStreamId },
              new Date()
            )
          )
        }
      }
      await QueueRepository.batchInsert(client, jobs)
    })
  }

  private async prepareAttempt(claimed: StartedPushDelivery, data: PushDeliverJobData): Promise<PreparedAttempt> {
    const { workspaceId, userId, kind } = claimed
    if (!claimed.subscription) return drop(PUSH_DELIVERY_STATUSES.SUPERSEDED, PUSH_SUPPRESSION_REASONS.SUPERSEDED)

    const deadline = sendDeadline(kind, claimed.sourceCreatedAt, claimed.expiresAt)
    if (sendableTtlSeconds(claimed.expiresAt, deadline, Date.now()) === null) {
      return drop(PUSH_DELIVERY_STATUSES.EXPIRED, PUSH_SUPPRESSION_REASONS.EXPIRED)
    }

    const content = await this.resolveContent(claimed, data)
    if (!content.valid) return drop(PUSH_DELIVERY_STATUSES.SUPPRESSED, content.reason)

    const recipient = await this.checkRecipient(workspaceId, userId, content.activity)
    if (!recipient.eligible) return drop(PUSH_DELIVERY_STATUSES.SUPPRESSED, recipient.reason)

    const { active } = await this.getTargetSubscriptions(workspaceId, userId)
    const targeted = active.some(
      (s) => s.id === claimed.subscriptionId && s.generation === claimed.subscriptionGeneration
    )
    if (!targeted) return drop(PUSH_DELIVERY_STATUSES.SUPPRESSED, PUSH_SUPPRESSION_REASONS.NOT_TARGETED)

    const workosUserId = content.withWorkosUserId ? await this.lookups.getWorkosUserId(workspaceId, userId) : null
    const payloadData = {
      ...content.data,
      ...(workosUserId ? { workosUserId } : {}),
      ...(content.withButtons
        ? {
            pushActions: recipient.prefs.pushActions,
            pushReminderMinutes: recipient.prefs.pushReminderMinutes,
            pushQuickReaction: recipient.prefs.pushQuickReaction,
          }
        : {}),
    }
    const receipt = content.receipt && supportsReceipts(claimed.subscription.receiptVersion) ? content.receipt : null
    return {
      send: true,
      subscription: claimed.subscription,
      data: payloadData,
      receipt,
      topic: content.topic,
      deadline,
    }
  }

  private async armAndRecordSend(
    claim: QueueClaim,
    started: StartedPushDelivery,
    { receipt, topic, subscription }: Extract<PreparedAttempt, { send: true }>
  ): Promise<{ receiptToken: string | null; claimedUntil: Date }> {
    const armed = await this.whileOwned(claim, async (client, claimedUntil) => {
      let receiptToken: string | null = null
      if (receipt) {
        const token = newReceiptToken()
        try {
          const armed = await withTransaction(client, async (savepoint) => {
            await PushReceiptRepository.lockDelivery(savepoint, {
              workspaceId: started.workspaceId,
              deliveryId: started.id,
            })
            const consentGeneration = await this.lookups.findAnalyticsConsentGrant(
              savepoint,
              started.workspaceId,
              started.userId
            )
            if (consentGeneration === null) return false
            return PushReceiptRepository.armDelivery(savepoint, {
              workspaceId: started.workspaceId,
              userId: started.userId,
              deliveryId: started.id,
              subscriptionId: started.subscriptionId,
              streamId: receipt.streamId,
              tokenHash: sha256Hex(token),
              consentGeneration,
              capabilityExpiresAt: new Date(started.expiresAt.getTime() + DELIVERY_RECEIPT_GRACE_MS),
              retainUntil: new Date(started.expiresAt.getTime() + PUSH_DELIVERY_RETENTION_MS),
            })
          })
          if (armed) receiptToken = token
        } catch (err) {
          this.receiptIssueFailed(started.kind, err)
        }
      }
      const recorded = await PushDeliveryRepository.recordSend(client, {
        workspaceId: started.workspaceId,
        deliveryId: started.id,
        version: started.version,
        sent: {
          topic: topic ?? null,
          withReceipt: receiptToken !== null,
          endpointHash: sha256Hex(subscription.endpoint),
        },
      })
      if (!recorded || claimedUntil.getTime() <= Date.now()) throw new PushClaimLostError()
      const extendedUntil = new Date(Math.max(claimedUntil.getTime(), Date.now() + PUSH_SEND_CLAIM_MS))
      const renewed = await QueueRepository.batchRenewClaims(client, {
        messageIds: [claim.messageId],
        claimedBy: claim.claimedBy,
        claimedUntil: extendedUntil,
      })
      if (renewed !== 1) throw new PushClaimLostError()
      return { receiptToken, claimedUntil: extendedUntil }
    })
    if (armed.receiptToken) this.telemetry.recordReceipt(PUSH_RECEIPT_RESULTS.ISSUED)
    return armed
  }

  private whileOwned<T>(claim: QueueClaim, work: (client: PoolClient, claimedUntil: Date) => Promise<T>): Promise<T> {
    return withTransaction(this.pool, async (client) => {
      const owned = await QueueRepository.lockClaim(client, claim)
      if (!owned) throw new PushClaimLostError()
      return work(client, owned.claimedUntil)
    })
  }

  private async armTestReceipts(
    workspaceId: string,
    userId: string,
    testId: string,
    subscriptions: PushSubscription[]
  ): Promise<{ tokens: Map<string, string>; progress: { expiresAt: string } | null }> {
    const tokens = new Map(
      subscriptions.filter((s) => supportsReceipts(s.receiptVersion)).map((s) => [s.id, newReceiptToken()] as const)
    )
    const now = Date.now()
    const expiresAt = new Date(now + TEST_RECEIPT_CAPABILITY_MS)
    try {
      await PushReceiptRepository.insertTestDevices(this.pool, {
        workspaceId,
        userId,
        testId,
        devices: subscriptions.map((s) => {
          const token = tokens.get(s.id)
          return {
            subscriptionId: s.id,
            deviceKey: s.deviceKey,
            userAgent: s.userAgent,
            tokenHash: token ? sha256Hex(token) : null,
          }
        }),
        capabilityExpiresAt: expiresAt,
        retainUntil: new Date(now + TEST_RECEIPT_RETENTION_MS),
      })
      for (let i = 0; i < tokens.size; i++) this.telemetry.recordReceipt(PUSH_RECEIPT_RESULTS.ISSUED)
      return { tokens, progress: { expiresAt: expiresAt.toISOString() } }
    } catch (err) {
      this.receiptIssueFailed(PUSH_SEND_KINDS.TEST, err)
      return { tokens: new Map(), progress: null }
    }
  }

  private receiptIssueFailed(kind: PushSendKind, err: unknown): void {
    this.telemetry.recordReceipt(PUSH_RECEIPT_RESULTS.ISSUE_FAILED)
    logger.warn({ kind, errorCode: safeErrorCode(err) }, "Push receipt capability not issued; sending without it")
  }

  private async deliveryReceiptAllowed(db: Querier, workspaceId: string, receipt: LivePushReceipt): Promise<boolean> {
    const grant = await this.lookups.findAnalyticsConsentGrant(db, workspaceId, receipt.userId)
    if (grant === null || grant !== receipt.consentGeneration) return false
    return receipt.streamId === null || !(await this.lookups.isE2eRootedStream(db, workspaceId, receipt.streamId))
  }

  private async resolveContent(claimed: StartedPushDelivery, data: PushDeliverJobData): Promise<ResolvedContent> {
    const { workspaceId, userId, sourceId } = claimed

    if (claimed.kind === PUSH_SEND_KINDS.ACTIVITY) {
      const resolution = await this.lookups.resolveActivityPush({
        workspaceId,
        userId,
        activityId: sourceId,
        plannedStreamId: data.sourceStreamId,
      })
      if (!resolution.valid) return { valid: false, reason: ACTIVITY_INVALID_REASONS[resolution.reason] }
      const source = resolution.source
      const isMissedCall = source.activityType === ActivityTypes.MISSED_CALL
      const isMention = isMentionActivityType(source.activityType)
      return {
        valid: true,
        activity: { activityType: source.activityType, streamId: source.streamId },
        receipt: source.encrypted || source.e2eRooted ? null : { streamId: source.streamId },
        withWorkosUserId: true,
        withButtons: source.activityType !== ActivityTypes.DOC_MENTION,
        topic: source.streamId ? streamPushTopic(workspaceId, source.streamId, isMention ? "m" : "") : undefined,
        data: {
          ...(isMissedCall ? { kind: "missed_call" as const, mode: source.mode ?? undefined } : {}),
          workspaceId,
          streamId: source.streamId,
          messageId: source.messageId,
          activityType: source.activityType,
          contentPreview: source.encrypted
            ? ENCRYPTED_MESSAGE_PREVIEW_LABEL
            : (resolvePushPreview(source.contentMarkdown) ?? undefined),
          streamName: source.streamName ?? undefined,
          authorName: source.authorName ?? undefined,
          authorAvatarUrl: source.authorAvatarUrl,
          emoji: source.emoji ? (toEmoji(source.emoji) ?? source.emoji) : undefined,
        },
      }
    }

    if (claimed.kind === PUSH_SEND_KINDS.SAVED_REMINDER) {
      const reminder =
        claimed.sourceGeneration === null
          ? null
          : await this.lookups.resolveFiredReminder({
              workspaceId,
              userId,
              savedId: sourceId,
              reminderGeneration: claimed.sourceGeneration,
            })
      if (!reminder) return { valid: false, reason: PUSH_SUPPRESSION_REASONS.SOURCE_GONE }
      return {
        valid: true,
        activity: null,
        receipt: reminder.e2eRooted ? null : { streamId: reminder.streamId },
        withWorkosUserId: false,
        withButtons: false,
        topic: pushTopic(sourceId),
        data: {
          kind: "saved_reminder",
          workspaceId,
          savedId: sourceId,
          streamId: reminder.streamId,
          messageId: reminder.messageId,
          conversationId: reminder.conversationId ?? undefined,
          streamName: reminder.streamName,
          contentPreview: resolvePushPreview(reminder.contentMarkdown) ?? reminder.title,
          unavailableReason: reminder.unavailableReason ?? null,
        },
      }
    }

    const outstanding = await this.lookups.isRewrapOutstanding({
      workspaceId,
      rootStreamId: sourceId,
      ownerUserId: userId,
    })
    if (!outstanding) return { valid: false, reason: PUSH_SUPPRESSION_REASONS.SOURCE_GONE }
    return {
      valid: true,
      activity: null,
      receipt: null,
      withWorkosUserId: true,
      withButtons: false,
      topic: pushTopic(sourceId, "r"),
      data: { kind: "rewrap_needed", workspaceId, streamId: sourceId },
    }
  }

  private async checkRecipient(
    workspaceId: string,
    userId: string,
    activity: { activityType: string; streamId: string | null } | null
  ): Promise<{ eligible: true; prefs: PushPreferences } | { eligible: false; reason: PushSuppressionReason }> {
    if (!(await this.lookups.isWorkspaceMember(workspaceId, userId))) {
      return { eligible: false, reason: PUSH_SUPPRESSION_REASONS.ACCESS_LOST }
    }
    const prefs = await this.lookups.getUserPushPreferences(workspaceId, userId)
    if (prefs.notificationLevel === PrefNotificationLevels.NONE) {
      return { eligible: false, reason: PUSH_SUPPRESSION_REASONS.PREF_NONE }
    }
    const muted = await this.muteReason(workspaceId, userId, prefs, new Date())
    if (muted) return { eligible: false, reason: muted }
    if (
      activity &&
      prefs.notificationLevel === PrefNotificationLevels.MENTIONS &&
      !(await this.shouldPushForMentionsMode(workspaceId, activity.activityType, activity.streamId))
    ) {
      return { eligible: false, reason: PUSH_SUPPRESSION_REASONS.MENTIONS_MODE }
    }
    return { eligible: true, prefs }
  }

  private async muteReason(
    workspaceId: string,
    userId: string,
    prefs: PushPreferences,
    quietAt: Date
  ): Promise<PushSuppressionReason | null> {
    if (await this.lookups.isNotificationPaused(workspaceId, userId)) return PUSH_SUPPRESSION_REASONS.PAUSED
    if (
      prefs.quietOutsideWorkingHours &&
      (await this.lookups.isOutsideWorkingHours(workspaceId, userId, prefs, quietAt))
    ) {
      return PUSH_SUPPRESSION_REASONS.QUIET_HOURS
    }
    return null
  }

  private async shouldPushForMentionsMode(
    workspaceId: string,
    activityType: string,
    streamId: string | null
  ): Promise<boolean> {
    if (isMentionActivityType(activityType)) {
      return true
    }

    if (activityType === ActivityTypes.MISSED_CALL) {
      return true
    }

    if ((activityType === ActivityTypes.MESSAGE || activityType === ActivityTypes.REACTION) && streamId !== null) {
      const streamType = await this.lookups.getStreamType(workspaceId, streamId)
      if (streamType === StreamTypes.DM || streamType === StreamTypes.SCRATCHPAD) {
        return true
      }
    }

    return false
  }

  async deliverCallRing(payload: CallInvitationCreatedOutboxPayload): Promise<void> {
    const kind = PUSH_SEND_KINDS.CALL_RING
    if (!this.canSend) return this.suppress(kind, PUSH_SUPPRESSION_REASONS.PUSH_DISABLED)
    const { workspaceId, targetUserId, attemptId, callId, streamId, inviter, mode, expiresAt, ringedAt } = payload

    const prefs = await this.lookups.getUserPushPreferences(workspaceId, targetUserId)
    if (prefs.notificationLevel === PrefNotificationLevels.NONE) {
      return this.suppress(kind, PUSH_SUPPRESSION_REASONS.PREF_NONE)
    }
    const muted = await this.muteReason(workspaceId, targetUserId, prefs, new Date(ringedAt))
    if (muted) return this.suppress(kind, muted)

    const subscriptions = await PushSubscriptionRepository.findByUserId(this.pool, workspaceId, targetUserId)
    if (subscriptions.length === 0) return this.suppress(kind, PUSH_SUPPRESSION_REASONS.NO_SUBSCRIPTIONS)

    const recipientWorkosUserId = await this.lookups.getWorkosUserId(workspaceId, targetUserId)
    const pushPayload = JSON.stringify({
      data: {
        kind: "call_ring",
        workspaceId,
        workosUserId: recipientWorkosUserId ?? undefined,
        attemptId,
        callId,
        streamId,
        inviterName: inviter.name ?? undefined,
        mode,
        expiresAt,
      },
    })

    await this.sendAndEvictStale(
      workspaceId,
      subscriptions,
      () => pushPayload,
      { ttlSeconds: CALL_RING_TTL_SECONDS, urgency: "high", topic: pushTopic(attemptId, "c") },
      kind
    )
  }

  async deliverCallRingCancel(payload: CallInvitationSettledOutboxPayload): Promise<void> {
    const kind = PUSH_SEND_KINDS.CALL_RING_CANCEL
    if (!this.canSend) return this.suppress(kind, PUSH_SUPPRESSION_REASONS.PUSH_DISABLED)
    const { workspaceId, targetUserId, attemptId, inviterName, ringedAt } = payload

    const prefs = await this.lookups.getUserPushPreferences(workspaceId, targetUserId)
    if (prefs.notificationLevel === PrefNotificationLevels.NONE) {
      return this.suppress(kind, PUSH_SUPPRESSION_REASONS.PREF_NONE)
    }
    const muted = await this.muteReason(workspaceId, targetUserId, prefs, new Date(ringedAt))
    if (muted) return this.suppress(kind, muted)

    const subscriptions = await PushSubscriptionRepository.findByUserId(this.pool, workspaceId, targetUserId)
    if (subscriptions.length === 0) return this.suppress(kind, PUSH_SUPPRESSION_REASONS.NO_SUBSCRIPTIONS)

    const pushPayload = JSON.stringify({
      data: {
        kind: "call_ring_cancel",
        workspaceId,
        attemptId,
        inviterName: inviterName ?? undefined,
        outcome: payload.outcome,
      },
    })

    await this.sendAndEvictStale(
      workspaceId,
      subscriptions,
      () => pushPayload,
      { ttlSeconds: CALL_RING_TTL_SECONDS, urgency: "high", topic: pushTopic(attemptId, "c") },
      kind
    )
  }

  private async sendAndEvictStale(
    workspaceId: string,
    subscriptions: PushSubscription[],
    payloadFor: (subscription: PushSubscription) => string,
    options: PushDeliveryOptions,
    kind: PushSendKind
  ): Promise<DeviceSendResult[]> {
    const results = await Promise.all(
      subscriptions.map(async (subscription) => {
        const result = await sendToDevice(subscription, payloadFor(subscription), options)
        this.telemetry.recordSendOutcome({ ...result, kind, provider: providerFamily(subscription.endpoint) })
        return { ...result, subscription }
      })
    )

    const stale = results
      .filter((r) => r.outcome === PUSH_PROVIDER_OUTCOMES.REGISTRATION_GONE)
      .map((r) => ({ id: r.subscription.id, generation: r.subscription.generation }))
    if (stale.length > 0) {
      try {
        await PushSubscriptionRepository.deleteByIdsAtGeneration(this.pool, workspaceId, stale)
      } catch (deleteErr) {
        logger.warn(
          { kind, count: stale.length, errorCode: safeErrorCode(deleteErr) },
          "Failed to delete stale push subscriptions"
        )
      }
    }
    return results
  }

  private async settleUnsent(
    db: Querier,
    started: StartedPushDelivery,
    status: TerminalPushDeliveryStatus,
    reason: string
  ): Promise<void> {
    await PushDeliveryRepository.settle(db, {
      workspaceId: started.workspaceId,
      deliveryId: started.id,
      version: started.version,
      settlement: { kind: "terminal", status, attempted: false, outcome: null, statusCode: null, reason },
    })
  }

  private suppress(kind: PushSendKind, reason: PushSuppressionReason): void {
    this.telemetry.recordSuppressed(kind, reason)
  }

  private recentDeviceKeys(deviceKeys: string[]): Promise<Set<string>> {
    return withSystemScope(() =>
      UserSessionRepository.getRecentDeviceKeys(this.pool, [...new Set(deviceKeys)], SESSION_EXPIRY_WINDOW_MS)
    )
  }

  private async getTargetSubscriptions(
    workspaceId: string,
    userId: string
  ): Promise<{ active: PushSubscription[]; expired: PushSubscription[] }> {
    const { allSubs, activeSessions } = await withClient(this.pool, async (client) => {
      const subs = await PushSubscriptionRepository.findByUserId(client, workspaceId, userId)
      if (subs.length === 0)
        return {
          allSubs: subs,
          activeSessions: [] as Awaited<ReturnType<typeof UserSessionRepository.getActiveSessions>>,
        }
      const sessions = await UserSessionRepository.getActiveSessions(
        client,
        workspaceId,
        userId,
        ACTIVE_SESSION_WINDOW_MS
      )
      return { allSubs: subs, activeSessions: sessions }
    })
    if (allSubs.length === 0) return { active: [], expired: [] }
    const recentDeviceKeys = await this.recentDeviceKeys(allSubs.map((sub) => sub.deviceKey))

    const activeSubs: PushSubscription[] = []
    const expiredSubs: PushSubscription[] = []
    for (const sub of allSubs) {
      if (isSessionLive(sub, recentDeviceKeys)) {
        activeSubs.push(sub)
      } else {
        expiredSubs.push(sub)
      }
    }

    if (activeSubs.length === 0) return { active: [], expired: expiredSubs }

    if (activeSessions.length === 0) return { active: activeSubs, expired: expiredSubs }

    const now = Date.now()
    const attendedDeviceKeys = new Set(
      activeSessions
        .filter(
          (s) =>
            s.lastFocusedAt !== null &&
            now - s.lastFocusedAt.getTime() < CURRENTLY_FOCUSED_WINDOW_MS &&
            s.lastInteractionAt !== null &&
            now - s.lastInteractionAt.getTime() < RECENT_INTERACTION_WINDOW_MS
        )
        .map((s) => s.deviceKey)
    )

    if (attendedDeviceKeys.size === 0) {
      return { active: activeSubs, expired: expiredSubs }
    }

    const matched = activeSubs.filter((sub) => attendedDeviceKeys.has(sub.deviceKey))
    const active = matched.length > 0 ? matched : activeSubs
    return { active, expired: expiredSubs }
  }
}

function isSessionLive(sub: PushSubscription, recentDeviceKeys: ReadonlySet<string>): boolean {
  return recentDeviceKeys.has(sub.deviceKey) || sub.updatedAt.getTime() > Date.now() - SESSION_EXPIRY_WINDOW_MS
}

function noDevicesReason(expired: PushSubscription[]): PushSuppressionReason {
  return expired.length > 0 ? PUSH_SUPPRESSION_REASONS.SESSIONS_EXPIRED : PUSH_SUPPRESSION_REASONS.NO_SUBSCRIPTIONS
}

function expiryFor(event: PushSourceEvent): Date {
  return new Date(event.createdAt.getTime() + MESSAGE_PUSH_TTL_SECONDS * 1_000)
}

function sendDeadline(kind: DurablePushKind, sourceCreatedAt: Date, expiresAt: Date): Date {
  if (kind !== PUSH_SEND_KINDS.REWRAP_NUDGE) return expiresAt
  return new Date(Math.min(expiresAt.getTime(), sourceCreatedAt.getTime() + REWRAP_WEBPUSH_REEMIT_MS))
}

function remainingSeconds(until: Date, nowMs: number): number {
  return Math.floor((until.getTime() - nowMs) / 1_000)
}

function sendableTtlSeconds(expiresAt: Date, deadline: Date, nowMs: number): number | null {
  const ttlSeconds = remainingSeconds(expiresAt, nowMs)
  return nowMs >= deadline.getTime() || ttlSeconds < 1 ? null : ttlSeconds
}

export interface PushDeliverJob {
  id: string
  data: PushDeliverJobData
  claim: QueueClaim
}

export class PushClaimLostError extends Error {
  readonly code = "PUSH_CLAIM_LOST"
  constructor() {
    super("push.deliver job lost its queue claim")
  }
}

function abandonedClaims(job: PushDeliverJob): number {
  return (job.data.abandonedClaims ?? 0) + job.claim.claimedCount - 1
}

function deliverJobId(data: PushDeliverJobData): string {
  return `${data.deliveryId}_a${data.attempt}`
}

function deliverJob(data: PushDeliverJobData, processAfter: Date): InsertQueueMessageParams {
  return {
    id: deliverJobId(data),
    queueName: JobQueues.PUSH_DELIVER,
    workspaceId: data.workspaceId,
    payload: data,
    processAfter,
    insertedAt: new Date(),
  }
}

function sessionExpiredJobs(workspaceId: string, subscriptions: PushSubscription[]): InsertQueueMessageParams[] {
  const bucket = Math.floor(Date.now() / SESSION_EXPIRED_NOTICE_BUCKET_MS)
  return subscriptions.map((s) => {
    const payload: PushSessionExpiredJobData = { workspaceId, subscriptionId: s.id, generation: s.generation }
    return {
      id: `${s.id}_expired_g${s.generation}_b${bucket}`,
      queueName: JobQueues.PUSH_SESSION_EXPIRED,
      workspaceId,
      payload,
      processAfter: new Date(),
      insertedAt: new Date(),
    }
  })
}

const ACTIVITY_INVALID_REASONS: Record<ActivityPushInvalidReason, PushSuppressionReason> = {
  gone: PUSH_SUPPRESSION_REASONS.SOURCE_GONE,
  not_pushable: PUSH_SUPPRESSION_REASONS.NOT_PUSHABLE,
  read: PUSH_SUPPRESSION_REASONS.READ,
  sealed: PUSH_SUPPRESSION_REASONS.SOURCE_GONE,
  access_lost: PUSH_SUPPRESSION_REASONS.ACCESS_LOST,
  moved: PUSH_SUPPRESSION_REASONS.SOURCE_GONE,
}

type PreparedAttempt =
  | {
      send: true
      subscription: NonNullable<StartedPushDelivery["subscription"]>
      data: Record<string, unknown>
      receipt: { streamId: string | null } | null
      topic: string | undefined
      deadline: Date
    }
  | { send: false; status: TerminalPushDeliveryStatus; reason: PushSuppressionReason }

type ResolvedContent =
  | {
      valid: true
      activity: { activityType: string; streamId: string | null } | null
      receipt: { streamId: string | null } | null
      withWorkosUserId: boolean
      withButtons: boolean
      topic: string | undefined
      data: Record<string, unknown>
    }
  | { valid: false; reason: PushSuppressionReason }

function supportsReceipts(receiptVersion: number | null): boolean {
  return receiptVersion !== null && receiptVersion >= PUSH_RECEIPT_SW_VERSION
}

function newReceiptToken(): string {
  return randomBytes(32).toString("base64url")
}

function sha256Hex(value: string): string {
  return createHash("sha256").update(value).digest("hex")
}

function drop(status: TerminalPushDeliveryStatus, reason: PushSuppressionReason): PreparedAttempt {
  return { send: false, status, reason }
}
