import type { Pool } from "pg"
import { withTransaction, type Querier } from "../db/index"
import pLimit from "p-limit"
import type { QueueRepository } from "./repository"
import type { TokenPoolRepository } from "./token-pool-repository"
import { CronRepository, type CronTick } from "./cron-repository"
import { calculateBackoffMs } from "../backoff"
import { logger } from "../logger"
import type { JobHandler, HandlerOptions, HandlerHooks, QueueJobMap, QueueTier, QueueFairnessMode } from "./job"
import { QueueFairness, QueueTiers, SYSTEM_JOB_WORKSPACE_ID } from "./job"
import { withSystemScope, withWorkspaceScope } from "../db/db-scope"
import type { QueueMetrics } from "./metrics"
import { queueId, workerId, tickerId, cronId } from "../id"
import { isUniqueViolation, safeErrorCode } from "../errors"

export interface TierConfig {
  maxActiveTokens: number
}

export interface QueueManagerConfig {
  pool: Pool
  queueRepository: typeof QueueRepository
  tokenPoolRepository: typeof TokenPoolRepository
  metrics?: QueueMetrics
  deferFor?: (error: Error) => number | null

  lockDurationMs?: number
  refreshIntervalMs?: number
  maxRetries?: number
  baseBackoffMs?: number
  scalingThreshold?: number
  claimBatchSize?: number
  processingConcurrency?: number

  pollIntervalMs?: number
  refillDebounceMs?: number
  stuckTokenWarnMs?: number

  tiers?: Partial<Record<QueueTier, TierConfig>>
}

const DEFAULT_CONFIG = {
  lockDurationMs: 10000,
  refreshIntervalMs: 5000,
  maxRetries: 5,
  baseBackoffMs: 500,
  scalingThreshold: 50,
  claimBatchSize: 20,
  processingConcurrency: 5,
  pollIntervalMs: 500,
  refillDebounceMs: 100,
  stuckTokenWarnMs: 60000,
  tierBudget: 5,
}

const DEFAULT_TIER: QueueTier = QueueTiers.INTERACTIVE

interface TierRuntimeState {
  tier: QueueTier
  budget: number
  fairness: QueueFairnessMode
  queueNames: string[]
  activeTokens: Map<string, Promise<void>>
  refillTimer: Timer | null
  cycleExhausted: boolean
  fillInProgress: boolean
}

export class QueueManager<M extends QueueJobMap<M>> {
  private readonly pool: Pool
  private readonly queueRepo: typeof QueueRepository
  private readonly tokenPoolRepo: typeof TokenPoolRepository
  private readonly metrics: QueueMetrics | undefined
  private readonly deferFor: ((error: Error) => number | null) | undefined
  private readonly lockDurationMs: number
  private readonly refreshIntervalMs: number
  private readonly maxRetries: number
  private readonly baseBackoffMs: number
  private readonly scalingThreshold: number
  private readonly claimBatchSize: number
  private readonly processingConcurrency: number
  private readonly pollIntervalMs: number
  private readonly refillDebounceMs: number
  private readonly stuckTokenWarnMs: number
  private readonly tierBudgets: Partial<Record<QueueTier, number>>
  private readonly handlers = new Map<string, JobHandler<unknown>>()
  private readonly handlerHooks = new Map<string, HandlerHooks<unknown>>()
  private readonly handlerTiers = new Map<string, QueueTier>()
  private readonly handlerFairness = new Map<string, QueueFairnessMode>()
  private readonly handlerMaxRetries = new Map<string, number>()
  private readonly privateLogQueues = new Set<string>()
  private readonly managerId: string
  private isStarted = false
  private isStopping = false

  private pollTimer: Timer | null = null
  private readonly tierState = new Map<string, TierRuntimeState>()
  private cycleStart = 0

  private readonly activeCronWorkers = new Set<Promise<void>>()
  private readonly activePolls = new Set<Promise<void>>()

  constructor(config: QueueManagerConfig) {
    const {
      pool,
      queueRepository,
      tokenPoolRepository,
      metrics,
      deferFor,
      lockDurationMs = DEFAULT_CONFIG.lockDurationMs,
      refreshIntervalMs = DEFAULT_CONFIG.refreshIntervalMs,
      maxRetries = DEFAULT_CONFIG.maxRetries,
      baseBackoffMs = DEFAULT_CONFIG.baseBackoffMs,
      scalingThreshold = DEFAULT_CONFIG.scalingThreshold,
      claimBatchSize = DEFAULT_CONFIG.claimBatchSize,
      processingConcurrency = DEFAULT_CONFIG.processingConcurrency,
      pollIntervalMs = DEFAULT_CONFIG.pollIntervalMs,
      refillDebounceMs = DEFAULT_CONFIG.refillDebounceMs,
      stuckTokenWarnMs = DEFAULT_CONFIG.stuckTokenWarnMs,
      tiers,
    } = config

    this.pool = pool
    this.queueRepo = queueRepository
    this.tokenPoolRepo = tokenPoolRepository
    this.metrics = metrics
    this.deferFor = deferFor
    this.lockDurationMs = lockDurationMs
    this.refreshIntervalMs = refreshIntervalMs
    this.maxRetries = maxRetries
    this.baseBackoffMs = baseBackoffMs
    this.scalingThreshold = scalingThreshold
    this.claimBatchSize = claimBatchSize
    this.processingConcurrency = processingConcurrency
    this.pollIntervalMs = pollIntervalMs
    this.refillDebounceMs = refillDebounceMs
    this.stuckTokenWarnMs = stuckTokenWarnMs

    this.tierBudgets = {}
    if (tiers) {
      for (const [tier, cfg] of Object.entries(tiers) as [QueueTier, TierConfig | undefined][]) {
        if (cfg) this.tierBudgets[tier] = cfg.maxActiveTokens
      }
    }

    this.managerId = tickerId()
  }

  registerHandler<Q extends keyof M & string>(
    queueName: Q,
    handler: JobHandler<M[Q]>,
    options?: HandlerOptions<M[Q]>
  ): void {
    if (this.isStarted) {
      throw new Error(`Cannot register handler for ${queueName}: queue already started`)
    }
    this.handlers.set(queueName, handler as JobHandler<unknown>)
    this.handlerTiers.set(queueName, options?.tier ?? DEFAULT_TIER)
    this.handlerFairness.set(queueName, options?.fairness ?? QueueFairness.NONE)
    if (options?.maxRetries !== undefined) {
      this.handlerMaxRetries.set(queueName, options.maxRetries)
    }
    if (options?.hooks) {
      this.handlerHooks.set(queueName, options.hooks as HandlerHooks<unknown>)
    }
    if (options?.privateLogs) {
      this.privateLogQueues.add(queueName)
    }
  }

  private jobLogFields(
    queueName: string,
    fields: { messageId?: string; messageIds?: string[]; workspaceId?: string; err?: unknown }
  ): Record<string, unknown> {
    if (!this.privateLogQueues.has(queueName)) return { queueName, ...fields }
    return {
      queueName,
      ...(fields.messageIds ? { messageCount: fields.messageIds.length } : {}),
      ...("err" in fields ? { errorCode: safeErrorCode(fields.err) } : {}),
    }
  }

  private buildTierState(): void {
    const groups = new Map<string, { tier: QueueTier; fairness: QueueFairnessMode; queueNames: string[] }>()
    for (const queueName of this.handlers.keys()) {
      const tier = this.handlerTiers.get(queueName) ?? DEFAULT_TIER
      const fairness = this.handlerFairness.get(queueName) ?? QueueFairness.NONE
      const key = `${tier}::${fairness}`
      const existing = groups.get(key)
      if (existing) {
        existing.queueNames.push(queueName)
      } else {
        groups.set(key, { tier, fairness, queueNames: [queueName] })
      }
    }

    this.tierState.clear()
    for (const [key, group] of groups) {
      const tierBudget = this.tierBudgets[group.tier] ?? DEFAULT_CONFIG.tierBudget
      this.tierState.set(key, {
        tier: group.tier,
        budget: tierBudget,
        fairness: group.fairness,
        queueNames: group.queueNames,
        activeTokens: new Map(),
        refillTimer: null,
        cycleExhausted: false,
        fillInProgress: false,
      })
    }
  }

  async schedule<Q extends keyof M & string>(
    queueName: Q,
    intervalSeconds: number,
    data: M[Q],
    workspaceId: string | null = null
  ): Promise<void> {
    const scheduleId = cronId()
    const { schedule, created } = await CronRepository.ensureSchedule(this.pool, {
      id: scheduleId,
      queueName,
      intervalSeconds,
      payload: data,
      workspaceId,
    })

    if (created) {
      logger.info({ scheduleId: schedule.id, queueName, intervalSeconds, workspaceId }, "Cron schedule created")
    } else {
      logger.debug({ scheduleId: schedule.id, queueName, intervalSeconds }, "Cron schedule already exists")
    }
  }

  async send<Q extends keyof M & string>(
    queueName: Q,
    data: M[Q],
    options?: {
      processAfter?: Date
      messageId?: string
      querier?: Querier
    }
  ): Promise<string> {
    const workspaceId = this.extractWorkspaceId(queueName, data)

    const messageId = options?.messageId ?? queueId()
    const now = new Date()
    const processAfter = options?.processAfter ?? now

    try {
      await this.queueRepo.insert(options?.querier ?? this.pool, {
        id: messageId,
        queueName,
        workspaceId,
        payload: data,
        processAfter,
        insertedAt: now,
      })
    } catch (error) {
      if (options?.messageId && !options.querier && isUniqueViolation(error, "queue_messages_pkey")) {
        logger.info(
          this.jobLogFields(queueName, { messageId, workspaceId }),
          "Queue message already enqueued (idempotent send)"
        )
        return messageId
      }
      throw error
    }

    this.metrics?.enqueued.inc({ queue: queueName, workspace_id: workspaceId })
    logger.debug(this.jobLogFields(queueName, { messageId, workspaceId }), "Message sent to queue")

    return messageId
  }

  start(): void {
    if (this.isStarted) {
      throw new Error("QueueManager already started")
    }

    this.isStarted = true
    this.buildTierState()
    this.trackPoll(() => this.runCycle())

    logger.info(
      {
        tiers: Array.from(this.tierState.values()).map((t) => ({
          tier: t.tier,
          budget: t.budget,
          fairness: t.fairness,
          queueNames: t.queueNames,
        })),
      },
      "QueueManager started"
    )
  }

  async stop(): Promise<void> {
    if (this.isStopping) {
      return
    }

    this.isStopping = true
    logger.info("QueueManager stopping...")

    if (this.pollTimer) {
      clearTimeout(this.pollTimer)
      this.pollTimer = null
    }

    for (const state of this.tierState.values()) {
      if (state.refillTimer) {
        clearTimeout(state.refillTimer)
        state.refillTimer = null
      }
    }

    await Promise.all(this.activePolls)

    const allActiveTokens: Promise<void>[] = []
    let activeTokenCount = 0
    for (const state of this.tierState.values()) {
      for (const promise of state.activeTokens.values()) {
        allActiveTokens.push(promise)
        activeTokenCount++
      }
    }
    const allActive = [...allActiveTokens, ...this.activeCronWorkers]
    if (allActive.length > 0) {
      logger.info(
        { activeTokens: activeTokenCount, activeCron: this.activeCronWorkers.size },
        "Waiting for active work to complete"
      )

      const timeout = new Promise((resolve) => setTimeout(resolve, 30000))
      const allWorkers = Promise.all(allActive)

      await Promise.race([allWorkers, timeout])

      let remaining = this.activeCronWorkers.size
      for (const state of this.tierState.values()) {
        remaining += state.activeTokens.size
      }
      if (remaining > 0) {
        logger.warn({ remainingWork: remaining }, "Some work did not complete within timeout")
      }
    }

    logger.info("QueueManager stopped")
  }

  private async runCycle(): Promise<void> {
    if (this.isStopping) {
      return
    }

    this.cycleStart = Date.now()

    if (this.tierState.size === 0) {
      logger.debug("No handlers registered yet, scheduling next cycle")
      this.scheduleNextCycle(0)
      return
    }

    for (const state of this.tierState.values()) {
      state.cycleExhausted = false
    }

    const fillResults = await Promise.allSettled(
      Array.from(this.tierState.values()).map((state) => this.fillSlots(state))
    )
    for (const result of fillResults) {
      if (result.status === "rejected") {
        logger.error({ err: result.reason }, "Tier fillSlots failed during cycle start")
      }
    }

    await this.processCronTicks()

    const elapsed = Date.now() - this.cycleStart
    this.scheduleNextCycle(elapsed)
  }

  private async fillSlots(state: TierRuntimeState): Promise<void> {
    if (this.isStopping || state.cycleExhausted || state.fillInProgress) {
      return
    }

    state.fillInProgress = true

    try {
      const availableSlots = state.budget - state.activeTokens.size
      if (availableSlots <= 0) {
        return
      }

      const now = new Date()

      const tokens = await this.tokenPoolRepo.batchLeaseTokens(this.pool, {
        leasedBy: this.managerId,
        leasedAt: now,
        leasedUntil: new Date(now.getTime() + this.lockDurationMs),
        now,
        limit: availableSlots,
        queueNames: state.queueNames,
        fairnessMode: state.fairness,
      })

      if (this.isStopping) {
        await Promise.all(tokens.map((token) => this.releaseToken(token.id)))
        return
      }

      if (tokens.length === 0) {
        state.cycleExhausted = true
        logger.debug({ tier: state.tier, fairness: state.fairness }, "Tier exhausted for this cycle")
        return
      }

      logger.debug(
        { tier: state.tier, tokenCount: tokens.length, activeTokens: state.activeTokens.size, budget: state.budget },
        "Leased tokens"
      )

      for (const token of tokens) {
        const promise = this.processToken(token).finally(() => {
          state.activeTokens.delete(token.id)
          this.debouncedFillSlots(state)
        })
        state.activeTokens.set(token.id, promise)
      }
    } finally {
      state.fillInProgress = false
    }
  }

  private debouncedFillSlots(state: TierRuntimeState): void {
    if (this.isStopping || state.cycleExhausted) {
      return
    }

    if (state.refillTimer) {
      clearTimeout(state.refillTimer)
    }

    state.refillTimer = setTimeout(() => {
      state.refillTimer = null
      this.trackPoll(() => this.fillSlots(state)).catch((err) => {
        logger.error({ err, tier: state.tier }, "Error filling slots, marking tier exhausted")
        state.cycleExhausted = true
      })
    }, this.refillDebounceMs)
  }

  private scheduleNextCycle(elapsedMs: number): void {
    if (this.isStopping) {
      return
    }

    const sleepMs = Math.max(0, this.pollIntervalMs - elapsedMs)
    logger.debug({ elapsedMs, sleepMs }, "Scheduling next cycle")

    this.pollTimer = setTimeout(() => {
      this.pollTimer = null
      this.trackPoll(() => this.runCycle()).catch((err) => {
        logger.error({ err }, "Error in polling cycle")
        this.scheduleNextCycle(0)
      })
    }, sleepMs)
  }

  private async trackPoll(poll: () => Promise<void>): Promise<void> {
    const settled = Promise.withResolvers<void>()
    this.activePolls.add(settled.promise)
    try {
      await poll()
    } finally {
      this.activePolls.delete(settled.promise)
      settled.resolve()
    }
  }

  private async processCronTicks(): Promise<void> {
    if (this.isStopping) {
      return
    }

    const now = new Date()
    const ticks = await CronRepository.batchLeaseTicks(this.pool, {
      leasedBy: this.managerId,
      leasedUntil: new Date(now.getTime() + this.lockDurationMs),
      limit: 10,
      now,
    })

    if (ticks.length > 0) {
      logger.debug({ tickCount: ticks.length }, "Leased cron ticks")
      for (const tick of ticks) {
        this.executeTick(tick)
      }
    }
  }

  private async processToken(token: { id: string; queueName: string; workspaceId: string }): Promise<void> {
    let tokenRenewalInProgress = false
    let isShuttingDown = false
    const startedAt = Date.now()
    const tokenRenewTimer = setInterval(async () => {
      if (isShuttingDown || tokenRenewalInProgress) {
        return
      }

      tokenRenewalInProgress = true
      try {
        const renewed = await this.renewTokenLease(token.id)
        if (!renewed) {
          logger.warn({ tokenId: token.id }, "Failed to renew token lease - may have been taken by another worker")
        } else {
          logger.debug({ tokenId: token.id }, "Token lease renewed")
        }
      } catch (err) {
        logger.warn(
          { tokenId: token.id, ...this.jobLogFields(token.queueName, { err }) },
          "Failed to renew token lease"
        )
      } finally {
        tokenRenewalInProgress = false
      }
    }, this.refreshIntervalMs)
    const stuckWarnTimer = setTimeout(() => {
      if (isShuttingDown) {
        return
      }

      const runtimeMs = Date.now() - startedAt
      this.metrics?.tokensStuck.inc({ queue: token.queueName, workspace_id: token.workspaceId })
      logger.warn(
        {
          tokenId: token.id,
          ...this.jobLogFields(token.queueName, { workspaceId: token.workspaceId }),
          runtimeMs,
          thresholdMs: this.stuckTokenWarnMs,
        },
        "Queue token exceeded stuck warning threshold"
      )
    }, this.stuckTokenWarnMs)

    try {
      await this.processMessagesForToken(token)
    } finally {
      isShuttingDown = true
      clearInterval(tokenRenewTimer)
      clearTimeout(stuckWarnTimer)

      while (tokenRenewalInProgress) {
        await new Promise((resolve) => setTimeout(resolve, 10))
      }

      await this.releaseToken(token.id)
    }
  }

  private async processMessagesForToken(token: { id: string; queueName: string; workspaceId: string }): Promise<void> {
    const workerIdValue = workerId()
    const now = new Date()

    const messages = await this.queueRepo.batchClaimMessages(this.pool, {
      queueName: token.queueName,
      workspaceId: token.workspaceId,
      claimedBy: workerIdValue,
      claimedAt: now,
      claimedUntil: new Date(now.getTime() + this.lockDurationMs),
      now,
      limit: this.claimBatchSize,
    })

    if (messages.length === 0) {
      return
    }

    logger.debug(
      { messageCount: messages.length, ...this.jobLogFields(token.queueName, { workspaceId: token.workspaceId }) },
      "Batch claimed messages"
    )

    const messageIds = messages.map((m) => m.id)
    const completedMessageIds = new Set<string>()
    let messageRenewalInProgress = false

    const messageRenewTimer = setInterval(async () => {
      if (messageRenewalInProgress) {
        logger.debug(
          this.jobLogFields(token.queueName, { messageIds }),
          "Skipping batch renewal - previous renewal still in progress"
        )
        return
      }

      const idsToRenew = messageIds.filter((id) => !completedMessageIds.has(id))
      if (idsToRenew.length === 0) {
        return
      }

      messageRenewalInProgress = true
      try {
        const renewed = await this.batchRenewClaims(idsToRenew, workerIdValue)
        logger.debug({ renewedCount: renewed, totalMessages: idsToRenew.length }, "Batch renewed claims")
      } catch (err) {
        logger.warn(this.jobLogFields(token.queueName, { messageIds: idsToRenew, err }), "Failed to batch renew claims")
      } finally {
        messageRenewalInProgress = false
      }
    }, this.refreshIntervalMs)

    try {
      const limit = pLimit(this.processingConcurrency)

      await Promise.all(
        messages.map((message) =>
          limit(async () => {
            try {
              await this.processMessage(message, workerIdValue, completedMessageIds)
            } catch {
              // INV-11-allow: processMessage logs and settles its own failure
            }
          })
        )
      )
    } finally {
      clearInterval(messageRenewTimer)
    }
  }

  private async renewTokenLease(tokenId: string): Promise<boolean> {
    const now = new Date()

    return await this.tokenPoolRepo.renewLease(this.pool, {
      tokenId,
      leasedBy: this.managerId,
      leasedUntil: new Date(now.getTime() + this.lockDurationMs),
    })
  }

  private async batchRenewClaims(messageIds: string[], workerId: string): Promise<number> {
    const now = new Date()

    return await this.queueRepo.batchRenewClaims(this.pool, {
      messageIds,
      claimedBy: workerId,
      claimedUntil: new Date(now.getTime() + this.lockDurationMs),
    })
  }

  private async processMessage(
    message: {
      id: string
      queueName: string
      workspaceId: string
      payload: unknown
      failedCount: number
      claimedCount: number
      insertedAt: Date
    },
    workerId: string,
    completedMessageIds: Set<string>
  ): Promise<void> {
    const workspaceId = message.workspaceId
    const handler = this.handlers.get(message.queueName)!

    const startTime = process.hrtime.bigint()
    this.metrics?.inFlight.inc({ queue: message.queueName })

    const maxRetries = this.handlerMaxRetries.get(message.queueName) ?? this.maxRetries

    try {
      await withJobScope(workspaceId, () =>
        handler({
          id: message.id,
          name: message.queueName,
          data: message.payload,
          attempt: message.failedCount,
          maxAttempts: maxRetries,
          claim: { messageId: message.id, claimedBy: workerId, claimedCount: message.claimedCount },
        })
      )

      await this.completeMessage(message.id, workerId)
      completedMessageIds.add(message.id)

      const durationSeconds = Number(process.hrtime.bigint() - startTime) / 1e9
      this.metrics?.inFlight.dec({ queue: message.queueName })
      this.metrics?.processed.inc({ queue: message.queueName, status: "success", workspace_id: workspaceId })
      this.metrics?.duration.observe({ queue: message.queueName, workspace_id: workspaceId }, durationSeconds)

      logger.debug(this.jobLogFields(message.queueName, { messageId: message.id }), "Message completed")
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err))

      const durationSeconds = Number(process.hrtime.bigint() - startTime) / 1e9
      this.metrics?.inFlight.dec({ queue: message.queueName })
      this.metrics?.duration.observe({ queue: message.queueName, workspace_id: workspaceId }, durationSeconds)

      const deferMs = this.deferFor?.(error) ?? null
      if (deferMs !== null) {
        await this.queueRepo.defer(this.pool, {
          messageId: message.id,
          claimedBy: workerId,
          reason: error.message,
          processAfter: new Date(Date.now() + deferMs),
        })
        this.metrics?.processed.inc({ queue: message.queueName, status: "deferred", workspace_id: workspaceId })
        return
      }

      logger.warn(
        this.jobLogFields(message.queueName, { messageId: message.id, err: error }),
        "Message processing failed"
      )

      const newFailedCount = message.failedCount + 1

      if (newFailedCount >= maxRetries) {
        await this.moveMessageToDlq(message, workerId, error)
        completedMessageIds.add(message.id)

        this.metrics?.processed.inc({ queue: message.queueName, status: "dlq", workspace_id: workspaceId })
        logger.error(
          this.jobLogFields(message.queueName, { messageId: message.id }),
          "Message moved to DLQ after exhausting retries"
        )
      } else {
        await this.retryMessage(message.id, workerId, error.message, newFailedCount)

        this.metrics?.processed.inc({ queue: message.queueName, status: "failed", workspace_id: workspaceId })
        logger.debug(
          { ...this.jobLogFields(message.queueName, { messageId: message.id }), retryCount: newFailedCount },
          "Message scheduled for retry"
        )
      }
    }
  }

  private async completeMessage(messageId: string, workerId: string): Promise<void> {
    const now = new Date()

    await this.queueRepo.complete(this.pool, {
      messageId,
      claimedBy: workerId,
      completedAt: now,
    })
  }

  private async retryMessage(
    messageId: string,
    workerId: string,
    error: string,
    newFailedCount: number
  ): Promise<void> {
    const now = new Date()
    const backoffMs = calculateBackoffMs({
      baseMs: this.baseBackoffMs,
      retryCount: newFailedCount,
    })

    await this.queueRepo.fail(this.pool, {
      messageId,
      claimedBy: workerId,
      error,
      processAfter: new Date(now.getTime() + backoffMs),
      now,
    })
  }

  private async moveMessageToDlq(
    message: {
      id: string
      queueName: string
      workspaceId: string
      payload: unknown
      failedCount: number
      insertedAt: Date
    },
    workerId: string,
    error: Error
  ): Promise<void> {
    const now = new Date()
    const hooks = this.handlerHooks.get(message.queueName)
    const onDLQHook = hooks?.onDLQ

    if (onDLQHook) {
      await withJobScope(message.workspaceId, () =>
        withTransaction(this.pool, async (client) => {
          await this.queueRepo.failDlq(client, {
            messageId: message.id,
            claimedBy: workerId,
            error: error.message,
            dlqAt: now,
          })

          try {
            await withTransaction(client, async (hookClient) => {
              await onDLQHook(hookClient, { id: message.id, name: message.queueName, data: message.payload }, error, {
                failedCount: message.failedCount,
                insertedAt: message.insertedAt,
                workspaceId: message.workspaceId,
              })
            })
          } catch (hookError) {
            logger.error(
              this.jobLogFields(message.queueName, { messageId: message.id, err: hookError }),
              "onDLQ hook failed - DLQ move will still commit"
            )
          }
        })
      )
    } else {
      await this.queueRepo.failDlq(this.pool, {
        messageId: message.id,
        claimedBy: workerId,
        error: error.message,
        dlqAt: now,
      })
    }
  }

  private async releaseToken(tokenId: string): Promise<void> {
    await this.tokenPoolRepo.deleteToken(this.pool, {
      tokenId,
      leasedBy: this.managerId,
    })
  }

  private executeTick(tick: CronTick): void {
    const workerPromise = (async () => {
      try {
        await this.queueRepo.insert(this.pool, {
          id: queueId(),
          queueName: tick.queueName,
          workspaceId: tick.workspaceId || "system",
          payload: tick.payload,
          processAfter: tick.executeAt,
          insertedAt: new Date(),
        })

        logger.debug(
          { scheduleId: tick.scheduleId, queueName: tick.queueName, executeAt: tick.executeAt },
          "Cron tick executed"
        )
      } catch (err) {
        logger.error({ scheduleId: tick.scheduleId, err }, "Failed to execute cron tick")
      } finally {
        try {
          await CronRepository.deleteTick(this.pool, {
            tickId: tick.id,
            leasedBy: this.managerId,
          })
        } catch (err) {
          logger.warn({ tickId: tick.id, err }, "Failed to delete cron tick")
        }
      }
    })()

    this.activeCronWorkers.add(workerPromise)
    workerPromise.finally(() => this.activeCronWorkers.delete(workerPromise))
  }

  private extractWorkspaceId(queueName: string, data: unknown): string {
    const isObject = data !== null && typeof data === "object"
    const workspaceId = isObject ? (data as Record<string, unknown>).workspaceId : undefined

    if (typeof workspaceId !== "string" || workspaceId === "") {
      throw new Error(`Invalid job data for queue ${queueName}: missing or invalid workspaceId`)
    }

    return workspaceId
  }
}

function withJobScope<T>(workspaceId: string, fn: () => T): T {
  return workspaceId === SYSTEM_JOB_WORKSPACE_ID ? withSystemScope(fn) : withWorkspaceScope(workspaceId, fn)
}
