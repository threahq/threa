import type { Pool } from "pg"
import { collectMentionActorRefs } from "@threahq/prosemirror"
import {
  BINDABLE_ATTACHMENT_SAFETY_STATUSES,
  type AttachmentSafetyStatus,
  type BridgeWriteAttachment,
  type BridgeWriteUser,
  type JSONContent,
} from "@threahq/types"
import { AttachmentRepository } from "../attachments"
import { MessageRepository, type Message } from "../messaging"
import type { FeatureFlagService } from "../feature-flags"
import type { Stream } from "../streams"
import { UserRepository } from "../workspaces"
import { logger } from "../../lib/logger"
import type { BridgeClient } from "./bridge-client"
import { copyWriteUnsupported, hostUnreachable, isHostUnreachable, writeRefused } from "./errors"
import { bridgeAddress, toActivePartner, type StreamConnectionPullService } from "./pull"
import { StreamConnectionRepository, type ConnectionRef } from "./repository"

const BINDABLE_STATUSES = new Set<AttachmentSafetyStatus>(BINDABLE_ATTACHMENT_SAFETY_STATUSES)

const PULL_ATTEMPTS = 3

interface Dependencies {
  pool: Pool
  bridgeClient: BridgeClient
  pullService: StreamConnectionPullService
  featureFlagService: FeatureFlagService
}

interface ForwardCaller {
  workspaceId: string
  userId: string
  stream: Stream
}

export class StreamConnectionForwardService {
  private readonly pool: Pool
  private readonly bridgeClient: BridgeClient
  private readonly pullService: StreamConnectionPullService
  private readonly featureFlagService: FeatureFlagService

  constructor(deps: Dependencies) {
    this.pool = deps.pool
    this.bridgeClient = deps.bridgeClient
    this.pullService = deps.pullService
    this.featureFlagService = deps.featureFlagService
  }

  async sendMessage(
    params: ForwardCaller & { clientMessageId: string; contentJson: JSONContent; attachmentIds: string[] }
  ): Promise<Message> {
    const { clientMessageId, contentJson } = params
    const { address, ref, author } = await this.open(params)
    const landed = await MessageRepository.findByClientMessageId(
      this.pool,
      params.workspaceId,
      params.stream.id,
      clientMessageId
    )
    if (landed?.authorId === params.userId) return landed
    const { messageId } = await this.bridgeClient.sendMessage(address, {
      streamId: params.stream.id,
      author,
      users: await this.mentionedOwnUsers(params.workspaceId, contentJson),
      clientMessageId,
      contentJson,
      attachments: await this.newUploads(params.workspaceId, params.userId, params.attachmentIds),
    })
    return this.settle(ref, params.stream.id, messageId)
  }

  async editMessage(
    params: ForwardCaller & { messageId: string; contentJson: JSONContent; attachmentIds: string[] }
  ): Promise<Message> {
    const { messageId, contentJson } = params
    const { address, ref, author } = await this.open(params)
    await this.assertOwnFiles(params.workspaceId, messageId, params.attachmentIds)
    await this.bridgeClient.editMessage(address, {
      streamId: params.stream.id,
      messageId,
      author,
      users: await this.mentionedOwnUsers(params.workspaceId, contentJson),
      contentJson,
    })
    return this.settle(ref, params.stream.id, messageId)
  }

  async deleteMessage(params: ForwardCaller & { messageId: string }): Promise<void> {
    const { address, ref, author } = await this.open(params)
    await this.bridgeClient.deleteMessage(address, {
      streamId: params.stream.id,
      messageId: params.messageId,
      authorId: author.id,
    })
    await this.catchUp(ref, params.stream.id)
  }

  async addReaction(params: ForwardCaller & { messageId: string; emoji: string }): Promise<Message> {
    const { address, ref, author } = await this.open(params)
    await this.bridgeClient.addReaction(address, {
      streamId: params.stream.id,
      messageId: params.messageId,
      emoji: params.emoji,
      author,
    })
    return this.settle(ref, params.stream.id, params.messageId)
  }

  async removeReaction(params: ForwardCaller & { messageId: string; emoji: string }): Promise<Message> {
    const { address, ref, author } = await this.open(params)
    await this.bridgeClient.removeReaction(address, {
      streamId: params.stream.id,
      messageId: params.messageId,
      emoji: params.emoji,
      authorId: author.id,
    })
    return this.settle(ref, params.stream.id, params.messageId)
  }

  private async open({ workspaceId, userId, stream }: ForwardCaller) {
    const flag = await this.featureFlagService.getWorkspaceFlag(workspaceId, "streamConnections")
    if (flag !== "on") throw writeRefused("Shared channels are off for this workspace")
    const connections = await StreamConnectionRepository.listLiveForStream(
      this.pool,
      workspaceId,
      stream.rootStreamId ?? stream.id
    )
    const connection = connections
      .map((live) => toActivePartner({ workspaceId, connectionId: live.id }, live))
      .find(Boolean)
    if (!connection) throw writeRefused("Stream is not a shared channel this workspace may write to")

    const user = await UserRepository.findById(this.pool, workspaceId, userId)
    if (!user) throw new Error(`User ${userId} is missing from ${workspaceId}`)
    const author: BridgeWriteUser = { id: user.id, name: user.name, slug: user.slug }
    return {
      address: bridgeAddress(connection),
      ref: { workspaceId, connectionId: connection.connectionId },
      author,
    }
  }

  private async mentionedOwnUsers(workspaceId: string, contentJson: JSONContent): Promise<BridgeWriteUser[]> {
    const ids = collectMentionActorRefs(contentJson).flatMap((ref) => (ref.actorType === "user" ? [ref.actorId] : []))
    const users = await UserRepository.findByIds(this.pool, workspaceId, ids)
    return users
      .filter((user) => user.originWorkspaceId === null)
      .map((user) => ({ id: user.id, name: user.name, slug: user.slug }))
  }

  private async assertOwnFiles(workspaceId: string, messageId: string, ids: string[]): Promise<void> {
    if (ids.length === 0) return
    const rows = await AttachmentRepository.findByIds(this.pool, workspaceId, ids)
    if (rows.length !== ids.length || rows.some((row) => row.messageId !== messageId)) {
      throw copyWriteUnsupported("Files can't be added to a sent message in a shared channel")
    }
  }

  private async newUploads(workspaceId: string, userId: string, ids: string[]): Promise<BridgeWriteAttachment[]> {
    const rows = await AttachmentRepository.findByIds(this.pool, workspaceId, ids)
    const sendable = rows.filter(
      (row) =>
        row.uploadedBy === userId && row.messageId === null && !row.e2eOnly && BINDABLE_STATUSES.has(row.safetyStatus)
    )
    if (sendable.length !== ids.length) {
      throw copyWriteUnsupported("Only files you just uploaded can be sent to a shared channel")
    }
    return sendable.map(({ id, filename, mimeType, sizeBytes, width, height }) => ({
      id,
      filename,
      mimeType,
      sizeBytes,
      width,
      height,
    }))
  }

  private async settle(ref: ConnectionRef, streamId: string, messageId: string): Promise<Message> {
    await this.catchUp(ref, streamId)
    const message = await MessageRepository.findById(this.pool, ref.workspaceId, messageId)
    if (!message) throw hostUnreachable(`Message ${messageId} did not reach the copy`)
    return message
  }

  private async catchUp(ref: ConnectionRef, streamId: string): Promise<void> {
    for (let attempt = 0; attempt < PULL_ATTEMPTS; attempt++) {
      try {
        if (await this.pullService.pull(ref, { streamId })) return
      } catch (error) {
        if (!isHostUnreachable(error)) throw error
        logger.warn({ ...ref, streamId, attempt, err: error }, "Catch-up pull could not reach the host")
      }
    }
    throw hostUnreachable(`Stream ${streamId} did not catch up with its host`)
  }
}
