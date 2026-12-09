import type { Pool } from "pg"
import type { Querier } from "../../db"
import { withTransaction } from "../../db"
import { botAccessRequestId, eventId } from "../../lib/id"
import { OutboxRepository } from "../../lib/outbox"
import {
  AuthorTypes,
  type AuthorType,
  type BotAccessRequestedEventPayload,
  type BotAccessStatusChangedEventPayload,
} from "@threahq/types"
import { StreamEventRepository } from "../streams"
import { BotAccessRequestRepository, type BotAccessRequest } from "./repository"

const BOT_ACCESS_OUTBOX_EVENT_TYPE = {
  "bot_access:requested": "stream:bot_access_requested",
  "bot_access:status_changed": "stream:bot_access_status_changed",
} as const

export interface BotGrantWriter {
  addBotToStreamOn(
    client: Querier,
    targetStreamId: string,
    botId: string,
    workspaceId: string,
    actorId: string
  ): Promise<void>
}

interface BotAccessRequestServiceDeps {
  pool: Pool
  streamService: BotGrantWriter
}

export interface RequestAccessParams {
  workspaceId: string
  streamId: string
  botId: string
  botName: string
  delegationId?: string
  delegationTitle?: string
  requestedByLabel?: string
}

export class BotAccessRequestService {
  private readonly pool: Pool
  private readonly streamService: BotGrantWriter

  constructor(deps: BotAccessRequestServiceDeps) {
    this.pool = deps.pool
    this.streamService = deps.streamService
  }

  async request(params: RequestAccessParams): Promise<{ request: BotAccessRequest; created: boolean }> {
    return withTransaction(this.pool, async (client) => {
      const { request, created } = await BotAccessRequestRepository.insertOrGetOpen(client, {
        id: botAccessRequestId(),
        workspaceId: params.workspaceId,
        streamId: params.streamId,
        botId: params.botId,
        botName: params.botName,
        delegationId: params.delegationId ?? null,
        delegationTitle: params.delegationTitle ?? null,
        requestedByLabel: params.requestedByLabel ?? null,
      })
      if (!created) return { request, created }

      const payload: BotAccessRequestedEventPayload = {
        requestId: request.id,
        botId: request.botId,
        botName: request.botName,
        delegationId: request.delegationId ?? undefined,
        delegationTitle: request.delegationTitle ?? undefined,
        requestedByLabel: request.requestedByLabel ?? undefined,
      }
      await this.appendRequestEvent(client, {
        workspaceId: request.workspaceId,
        streamId: request.streamId,
        eventType: "bot_access:requested",
        payload,
        actorId: request.botId,
        actorType: AuthorTypes.BOT,
      })
      return { request, created }
    })
  }

  async getById(params: { workspaceId: string; id: string }): Promise<BotAccessRequest | null> {
    return BotAccessRequestRepository.findById(this.pool, params.workspaceId, params.id)
  }

  async approve(params: {
    workspaceId: string
    id: string
    streamId?: string
    approvedBy: string
  }): Promise<BotAccessRequest | null> {
    return withTransaction(this.pool, async (client) => {
      const approved = await BotAccessRequestRepository.approve(client, {
        workspaceId: params.workspaceId,
        id: params.id,
        streamId: params.streamId,
        resolvedBy: params.approvedBy,
      })
      if (!approved) return null

      await this.streamService.addBotToStreamOn(
        client,
        approved.streamId,
        approved.botId,
        approved.workspaceId,
        params.approvedBy
      )
      await this.appendStatusEvent(client, approved)
      return approved
    })
  }

  async deny(params: {
    workspaceId: string
    id: string
    streamId?: string
    deniedBy: string
  }): Promise<BotAccessRequest | null> {
    return withTransaction(this.pool, async (client) => {
      const denied = await BotAccessRequestRepository.deny(client, {
        workspaceId: params.workspaceId,
        id: params.id,
        streamId: params.streamId,
        resolvedBy: params.deniedBy,
      })
      if (!denied) return null
      await this.appendStatusEvent(client, denied)
      return denied
    })
  }

  private async appendStatusEvent(client: Querier, request: BotAccessRequest): Promise<void> {
    const payload: BotAccessStatusChangedEventPayload = {
      requestId: request.id,
      status: request.status === "approved" ? "approved" : "denied",
      resolvedBy: request.resolvedBy ?? undefined,
      delegationId: request.delegationId ?? undefined,
      delegationTitle: request.delegationTitle ?? undefined,
    }
    await this.appendRequestEvent(client, {
      workspaceId: request.workspaceId,
      streamId: request.streamId,
      eventType: "bot_access:status_changed",
      payload,
      actorId: request.resolvedBy ?? undefined,
      actorType: AuthorTypes.USER,
    })
  }

  private async appendRequestEvent(
    client: Querier,
    params: {
      workspaceId: string
      streamId: string
      eventType: keyof typeof BOT_ACCESS_OUTBOX_EVENT_TYPE
      payload: BotAccessRequestedEventPayload | BotAccessStatusChangedEventPayload
      actorId?: string
      actorType: AuthorType
    }
  ): Promise<void> {
    const event = await StreamEventRepository.insert(client, {
      id: eventId(),
      workspaceId: params.workspaceId,
      streamId: params.streamId,
      eventType: params.eventType,
      payload: params.payload,
      actorId: params.actorId,
      actorType: params.actorType,
    })
    await OutboxRepository.insert(client, BOT_ACCESS_OUTBOX_EVENT_TYPE[params.eventType], {
      workspaceId: params.workspaceId,
      streamId: params.streamId,
      event,
    })
  }
}
