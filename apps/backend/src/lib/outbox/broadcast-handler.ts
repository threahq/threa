import { Server, type Namespace } from "socket.io"
import type { Pool } from "pg"
import {
  OutboxRepository,
  isOutboxEventType,
  type OutboxEvent,
  botInvocationControlPayloadSchema,
  botInvocationCancelledPayloadSchema,
  botDecisionPayloadSchema,
  type BotInvocationAvailableOutboxPayload,
  type BotInvocationClaimedOutboxPayload,
  type BotActiveActorChangedOutboxPayload,
  type BotResyncOutboxPayload,
  type BotE2eGrantOutboxPayload,
  type BotE2eRevokeOutboxPayload,
  type BotSessionArchivedOutboxPayload,
  type BotSessionRestoredOutboxPayload,
  type StreamDelegationCreatedOutboxPayload,
  type StreamDelegationStatusChangedOutboxPayload,
  type StreamBotAccessStatusChangedOutboxPayload,
  type CallTransportTransferChangedOutboxPayload,
  type WorkspaceUserRemovedOutboxPayload,
  type WorkspaceUserUpdatedOutboxPayload,
  SYNC_LOG_EXCLUDED_EVENT_TYPES,
} from "./repository"
import { resolveDeliveryGroups, emitToGroups, syncPermissionRooms } from "./delivery-groups"
import { logger } from "../logger"
import { appendToSyncLog, type SyncLogEntryInput } from "../../features/sync"
import { UserRepository, isClaimedUser } from "../../features/workspaces"
import { resolveSessionPermissions } from "../../features/workspace-authz"
import { resolveAudiences } from "./audiences"
import { CursorLock, ensureListenerFromLatest, DebounceWithMaxWait, type ProcessResult } from "@threahq/backend-common"
import type { OutboxHandler } from "@threahq/backend-common"
import type { DelegationStatusChangedEventPayload } from "@threahq/types"
import { invalidatePointersForEvent } from "../../features/messaging"
import { evictRevokedRoomsForEvent } from "./room-eviction"
import { CALLS_NAMESPACE, callRoom } from "../call-routing"
import {
  outboxBatchSize,
  outboxDispatchLagSeconds,
  outboxBatchProcessSeconds,
  outboxEventsEmitted,
} from "../observability"

export interface BroadcastHandlerConfig {
  batchSize?: number
  debounceMs?: number
  maxWaitMs?: number
  lockDurationMs?: number
  refreshIntervalMs?: number
  maxRetries?: number
  baseBackoffMs?: number
}

interface RoutedEvent {
  groups: string[] | null
  syncId?: bigint
}

const DEFAULT_CONFIG = {
  batchSize: 100,
  debounceMs: 10,
  maxWaitMs: 50,
  lockDurationMs: 10_000,
  refreshIntervalMs: 5_000,
  maxRetries: 5,
  baseBackoffMs: 1_000,
}

export class BroadcastHandler implements OutboxHandler {
  readonly listenerId = "broadcast"

  private readonly db: Pool
  private readonly io: Server
  private readonly botNamespace: Namespace
  private readonly cursorLock: CursorLock
  private readonly debouncer: DebounceWithMaxWait
  private readonly batchSize: number

  constructor(db: Pool, io: Server, botNamespace: Namespace, config?: BroadcastHandlerConfig) {
    this.db = db
    this.io = io
    this.botNamespace = botNamespace
    this.batchSize = config?.batchSize ?? DEFAULT_CONFIG.batchSize

    this.cursorLock = new CursorLock({
      pool: db,
      listenerId: this.listenerId,
      lockDurationMs: config?.lockDurationMs ?? DEFAULT_CONFIG.lockDurationMs,
      refreshIntervalMs: config?.refreshIntervalMs ?? DEFAULT_CONFIG.refreshIntervalMs,
      maxRetries: config?.maxRetries ?? DEFAULT_CONFIG.maxRetries,
      baseBackoffMs: config?.baseBackoffMs ?? DEFAULT_CONFIG.baseBackoffMs,
      batchSize: this.batchSize,
    })

    this.debouncer = new DebounceWithMaxWait(
      () => this.processEvents(),
      config?.debounceMs ?? DEFAULT_CONFIG.debounceMs,
      config?.maxWaitMs ?? DEFAULT_CONFIG.maxWaitMs,
      (err) => logger.error({ err, listenerId: this.listenerId }, "BroadcastHandler debouncer error")
    )
  }

  async ensureListener(): Promise<void> {
    await ensureListenerFromLatest(this.db, this.listenerId)
  }

  handle(): void {
    this.debouncer.trigger()
  }

  private async processEvents(): Promise<void> {
    await this.cursorLock.run(async (cursor, processedIds): Promise<ProcessResult> => {
      const batchStartedAt = Date.now()
      const events = await OutboxRepository.fetchAfterId(this.db, cursor, this.batchSize, processedIds)

      if (events.length === 0) {
        return { status: "no_events" }
      }

      outboxBatchSize.observe(events.length)

      let routed: Map<bigint, RoutedEvent>
      try {
        routed = await this.sequenceEvents(events)
      } catch (err) {
        const error = err instanceof Error ? err : new Error(String(err))
        return { status: "error", error }
      }

      const seen: bigint[] = []

      try {
        for (const event of events) {
          await this.syncRoleRooms(event)
          this.broadcastEvent(event, routed.get(event.id))
          outboxDispatchLagSeconds.observe(Math.max(0, (Date.now() - event.createdAt.getTime()) / 1000))
          outboxEventsEmitted.inc({ event_type: event.eventType })
          await invalidatePointersForEvent(event, this.db, this.io)
          await evictRevokedRoomsForEvent(event, this.db, this.io)
          seen.push(event.id)
        }

        outboxBatchProcessSeconds.observe((Date.now() - batchStartedAt) / 1000)

        return { status: "processed", processedIds: seen }
      } catch (err) {
        const error = err instanceof Error ? err : new Error(String(err))

        if (seen.length > 0) {
          return { status: "error", error, processedIds: seen }
        }

        return { status: "error", error }
      }
    })
  }

  private async sequenceEvents(events: OutboxEvent[]): Promise<Map<bigint, RoutedEvent>> {
    const routed = new Map<bigint, RoutedEvent>()
    const byWorkspace = new Map<string, SyncLogEntryInput[]>()

    for (const { event, groups } of await resolveAudiences(this.db, events)) {
      routed.set(event.id, { groups })
      if (groups === null || groups.length === 0 || SYNC_LOG_EXCLUDED_EVENT_TYPES.has(event.eventType)) {
        continue
      }
      const { workspaceId } = event.payload
      if (typeof workspaceId !== "string" || workspaceId.length === 0) {
        continue
      }
      let entries = byWorkspace.get(workspaceId)
      if (!entries) {
        entries = []
        byWorkspace.set(workspaceId, entries)
      }
      entries.push({ outboxEventId: event.id, eventType: event.eventType, groups, payload: event.payload })
    }

    for (const [workspaceId, entries] of byWorkspace) {
      const logged = await appendToSyncLog(this.db, workspaceId, entries)
      for (const [outboxEventId, { syncId, groups }] of logged) {
        const entry = routed.get(outboxEventId)
        if (entry) {
          entry.syncId = syncId
          entry.groups = groups
        }
      }
    }

    return routed
  }

  private async syncRoleRooms(event: OutboxEvent): Promise<void> {
    if (isOutboxEventType(event, "workspace_user:updated")) {
      const { workspaceId, user } = event.payload as WorkspaceUserUpdatedOutboxPayload
      const current = await UserRepository.findById(this.db, workspaceId, user.id)
      const permissions =
        current && isClaimedUser(current) ? await resolveSessionPermissions(this.db, workspaceId, current) : null
      syncPermissionRooms(this.io, workspaceId, user.id, permissions ?? [])
    }
    if (isOutboxEventType(event, "workspace_user:removed")) {
      const { workspaceId, removedUserId } = event.payload as WorkspaceUserRemovedOutboxPayload
      syncPermissionRooms(this.io, workspaceId, removedUserId, [])
    }
  }

  private broadcastEvent(event: OutboxEvent, routedEvent: RoutedEvent | undefined): void {
    const groups = routedEvent !== undefined ? routedEvent.groups : resolveDeliveryGroups(event)

    if (groups === null) {
      this.dispatchBotEvent(event)
      return
    }

    emitToGroups(this.io, event, groups, routedEvent?.syncId)
    if (isOutboxEventType(event, "call:transport_transfer_changed")) {
      const payload = event.payload as CallTransportTransferChangedOutboxPayload
      this.io.of(CALLS_NAMESPACE).to(callRoom(payload.callId)).emit(event.eventType, event.payload)
    }

    if (isOutboxEventType(event, "stream:delegation_created")) {
      const payload = event.payload as StreamDelegationCreatedOutboxPayload
      const created = payload.event.payload as { delegationId?: string; title?: string }
      this.botNamespace.to(`bot:${payload.workspaceId}`).emit("delegation:available", {
        workspaceId: payload.workspaceId,
        streamId: payload.streamId,
        delegationId: created.delegationId,
        title: created.title,
      })
    }

    if (isOutboxEventType(event, "stream:delegation_status_changed")) {
      const payload = event.payload as StreamDelegationStatusChangedOutboxPayload
      const changed = payload.event.payload as DelegationStatusChangedEventPayload
      if (changed.status === "open" && changed.delegationId) {
        this.botNamespace.to(`bot:${payload.workspaceId}`).emit("delegation:available", {
          workspaceId: payload.workspaceId,
          streamId: payload.streamId,
          delegationId: changed.delegationId,
        })
      }
    }

    if (isOutboxEventType(event, "stream:bot_access_status_changed")) {
      const payload = event.payload as StreamBotAccessStatusChangedOutboxPayload
      const changed = payload.event.payload as {
        status?: string
        delegationId?: string
        delegationTitle?: string
      }
      if (changed.status === "approved" && changed.delegationId) {
        this.botNamespace.to(`bot:${payload.workspaceId}`).emit("delegation:available", {
          workspaceId: payload.workspaceId,
          streamId: payload.streamId,
          delegationId: changed.delegationId,
          title: changed.delegationTitle,
        })
      }
    }
  }

  private dispatchBotEvent(event: OutboxEvent): void {
    const { workspaceId } = event.payload
    const botNs = this.botNamespace

    if (isOutboxEventType(event, "bot_invocation:available")) {
      const payload = event.payload as BotInvocationAvailableOutboxPayload
      if (payload.targetRuntimeSessionId) {
        botNs
          .to(`bot:${workspaceId}:bot:${payload.botId}:session:${payload.targetRuntimeSessionId}`)
          .to(`bot:${workspaceId}:bot:${payload.botId}:supervisor`)
          .emit(event.eventType, payload)
      } else if (payload.targetInstanceId) {
        botNs
          .to(`bot:${workspaceId}:bot:${payload.botId}:instance:${payload.targetInstanceId}`)
          .emit(event.eventType, payload)
      } else {
        botNs.to(`bot:${workspaceId}:bot:${payload.botId}`).emit(event.eventType, payload)
      }
      return
    }

    if (
      isOutboxEventType(event, "bot_invocation:input_updated") ||
      isOutboxEventType(event, "bot_invocation:cancelled")
    ) {
      const parsed = (
        isOutboxEventType(event, "bot_invocation:cancelled")
          ? botInvocationCancelledPayloadSchema
          : botInvocationControlPayloadSchema
      ).safeParse(event.payload)
      if (!parsed.success) {
        logger.error(
          { eventId: event.id, eventType: event.eventType, issues: parsed.error.issues },
          "dispatchBotEvent: dropping malformed invocation control event"
        )
        return
      }
      const payload = parsed.data
      let room = `bot:${workspaceId}:bot:${payload.botId}`
      if (payload.targetInstanceId) room = `${room}:instance:${payload.targetInstanceId}`
      if (payload.targetRuntimeSessionId)
        room = `bot:${workspaceId}:bot:${payload.botId}:session:${payload.targetRuntimeSessionId}`
      botNs.to(room).emit(event.eventType, payload)
      return
    }

    if (isOutboxEventType(event, "bot_decision:resolved") || isOutboxEventType(event, "bot_decision:cancelled")) {
      const parsed = botDecisionPayloadSchema.safeParse(event.payload)
      if (!parsed.success) {
        logger.error(
          { eventId: event.id, eventType: event.eventType, issues: parsed.error.issues },
          "dispatchBotEvent: dropping malformed decision event"
        )
        return
      }
      const payload = parsed.data
      const socketEvent = event.eventType === "bot_decision:resolved" ? "decision:resolved" : "decision:cancelled"
      botNs.to(`bot:${workspaceId}:bot:${payload.botId}:session:${payload.runtimeSessionId}`).emit(socketEvent, payload)
      return
    }

    if (isOutboxEventType(event, "bot_invocation:claimed")) {
      const payload = event.payload as BotInvocationClaimedOutboxPayload
      botNs.to(`bot:${workspaceId}:bot:${payload.botId}`).emit(event.eventType, payload)
      return
    }

    if (isOutboxEventType(event, "bot:active_actor_changed")) {
      const payload = event.payload as BotActiveActorChangedOutboxPayload
      for (const botId of payload.affectedBotIds) {
        botNs.to(`bot:${workspaceId}:bot:${botId}`).emit(event.eventType, payload)
      }
      return
    }

    if (isOutboxEventType(event, "bot:e2e_grant")) {
      const payload = event.payload as BotE2eGrantOutboxPayload
      botNs.to(`bot:${workspaceId}:bot:${payload.botId}`).emit(event.eventType, payload)
      return
    }

    if (isOutboxEventType(event, "bot:e2e_revoke")) {
      const payload = event.payload as BotE2eRevokeOutboxPayload
      botNs.to(`bot:${workspaceId}:bot:${payload.botId}`).emit(event.eventType, payload)
      return
    }

    if (isOutboxEventType(event, "bot:resync")) {
      const payload = event.payload as BotResyncOutboxPayload
      if (payload.instanceId && payload.botId) {
        botNs
          .to(`bot:${workspaceId}:bot:${payload.botId}:instance:${payload.instanceId}`)
          .emit(event.eventType, payload)
      } else if (payload.botId) {
        botNs.to(`bot:${workspaceId}:bot:${payload.botId}`).emit(event.eventType, payload)
      } else {
        botNs.to(`bot:${workspaceId}`).emit(event.eventType, payload)
      }
      return
    }

    if (isOutboxEventType(event, "bot:session_archived")) {
      const payload = event.payload as BotSessionArchivedOutboxPayload
      botNs
        .to(`bot:${workspaceId}:bot:${payload.botId}:session:${payload.runtimeSessionId}`)
        .to(`bot:${workspaceId}:bot:${payload.botId}:instance:${payload.instanceId}`)
        .emit(event.eventType, payload)
      return
    }

    if (isOutboxEventType(event, "bot:session_restored")) {
      const payload = event.payload as BotSessionRestoredOutboxPayload
      botNs
        .to(`bot:${workspaceId}:bot:${payload.botId}:session:${payload.runtimeSessionId}`)
        .to(`bot:${workspaceId}:bot:${payload.botId}:instance:${payload.instanceId}`)
        .to(`bot:${workspaceId}:bot:${payload.botId}:supervisor`)
        .emit(event.eventType, payload)
      return
    }

    logger.warn({ eventType: event.eventType }, "dispatchBotEvent: unhandled bot-scoped event type")
  }
}
