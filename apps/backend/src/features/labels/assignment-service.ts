import type { Pool, PoolClient } from "pg"
import {
  LabelableResourceTypes,
  LabelActorTypes,
  type Label,
  type LabelActor,
  type LabelAssignment,
  type LabelableResourceType,
} from "@threahq/types"
import { generateSlug } from "@threahq/backend-common"
import { withTransaction } from "../../db"
import { HttpError } from "../../lib/errors"
import { OutboxRepository } from "../../lib/outbox"
import { listAccessibleStreamIds } from "../streams"
import { MessageRepository } from "../messaging"
import type { BotChannelService } from "../api-keys"
import { LabelRepository, LabelAssignmentRepository } from "./repository"
import type { LabelService, UpsertLabelByNameParams } from "./service"

interface LabelAssignmentServiceDeps {
  pool: Pool
  labelService: LabelService
  botChannelService: BotChannelService
}

export interface AssignLabelParams {
  workspaceId: string
  actor: LabelActor
  labelId: string
  resourceType: LabelableResourceType
  resourceId: string
}

export interface AssignLabelByNameParams extends UpsertLabelByNameParams {
  resourceType: LabelableResourceType
  resourceId: string
}

export class LabelAssignmentService {
  private readonly pool: Pool
  private readonly labelService: LabelService
  private readonly botChannelService: BotChannelService

  constructor(deps: LabelAssignmentServiceDeps) {
    this.pool = deps.pool
    this.labelService = deps.labelService
    this.botChannelService = deps.botChannelService
  }

  async listForViewer(workspaceId: string, actor: LabelActor): Promise<LabelAssignment[]> {
    const rows = await LabelAssignmentRepository.listForActor(this.pool, workspaceId, actor.id)
    if (actor.type !== LabelActorTypes.BOT) return rows

    const streamRows = rows.filter((a) => a.resourceType === LabelableResourceTypes.STREAM)
    if (streamRows.length === 0) return []
    const accessible = await this.accessibleStreamIds(
      workspaceId,
      actor,
      streamRows.map((a) => a.resourceId)
    )
    return streamRows.filter((a) => accessible.has(a.resourceId))
  }

  async assign(params: AssignLabelParams): Promise<LabelAssignment> {
    return withTransaction(this.pool, async (client) => {
      const label = await LabelRepository.findById(client, params.workspaceId, params.labelId)
      if (!label || label.archivedAt || label.creatorUserId !== params.actor.id) {
        throw new HttpError("Label not found", { status: 404, code: "LABEL_NOT_FOUND" })
      }

      await this.assertResourceAccess(client, params.actor, params.workspaceId, params.resourceType, params.resourceId)

      return this.assignWithin(client, label, params)
    })
  }

  async assignByName(params: AssignLabelByNameParams): Promise<{ label: Label; assignment: LabelAssignment }> {
    return withTransaction(this.pool, (client) => this.assignByNameInTransaction(client, params))
  }

  async assignByNameInTransaction(
    client: PoolClient,
    params: AssignLabelByNameParams
  ): Promise<{ label: Label; assignment: LabelAssignment }> {
    await this.assertResourceAccess(client, params.actor, params.workspaceId, params.resourceType, params.resourceId)

    const { label } = await this.labelService.upsertByNameWithin(client, params)
    const assignment = await this.assignWithin(client, label, {
      workspaceId: params.workspaceId,
      actor: params.actor,
      labelId: label.id,
      resourceType: params.resourceType,
      resourceId: params.resourceId,
    })
    return { label, assignment }
  }

  async inheritInTransaction(
    client: PoolClient,
    params: {
      workspaceId: string
      from: { resourceType: LabelableResourceType; resourceId: string }
      to: { resourceType: LabelableResourceType; resourceId: string }
    }
  ): Promise<LabelAssignment[]> {
    const assignments = await LabelAssignmentRepository.copyForResource(client, params)
    for (const assignment of assignments) {
      await OutboxRepository.insert(client, "label:assigned", {
        workspaceId: params.workspaceId,
        targetUserId: assignment.userId,
        assignment,
      })
    }
    return assignments
  }

  private async assignWithin(client: PoolClient, label: Label, params: AssignLabelParams): Promise<LabelAssignment> {
    const assignment = await LabelAssignmentRepository.assign(client, {
      workspaceId: params.workspaceId,
      labelId: label.id,
      resourceType: params.resourceType,
      resourceId: params.resourceId,
      actorType: params.actor.type,
      userId: params.actor.id,
    })

    await OutboxRepository.insert(client, "label:assigned", {
      workspaceId: params.workspaceId,
      targetUserId: params.actor.id,
      assignment,
    })

    return assignment
  }

  async unassign(params: AssignLabelParams): Promise<void> {
    await withTransaction(this.pool, async (client) => {
      await this.unassignWithin(client, params)
    })
  }

  async unassignByName(params: {
    workspaceId: string
    actor: LabelActor
    name: string
    resourceType: LabelableResourceType
    resourceId: string
  }): Promise<void> {
    await withTransaction(this.pool, async (client) => {
      const trimmedName = params.name.trim()
      if (trimmedName.length === 0) {
        throw new HttpError("Label name is required", { status: 400, code: "VALIDATION_ERROR" })
      }
      const slug = generateSlug(trimmedName) || "label"
      const label = await LabelRepository.findByOwnerSlug(client, params.workspaceId, params.actor.id, slug)
      if (!label) {
        throw new HttpError("Label not found", { status: 404, code: "LABEL_NOT_FOUND" })
      }
      await this.unassignWithin(client, {
        workspaceId: params.workspaceId,
        actor: params.actor,
        labelId: label.id,
        resourceType: params.resourceType,
        resourceId: params.resourceId,
      })
    })
  }

  private async unassignWithin(client: PoolClient, params: AssignLabelParams): Promise<void> {
    const removed = await LabelAssignmentRepository.unassign(client, {
      workspaceId: params.workspaceId,
      labelId: params.labelId,
      resourceType: params.resourceType,
      resourceId: params.resourceId,
      userId: params.actor.id,
    })
    if (!removed) return

    await OutboxRepository.insert(client, "label:unassigned", {
      workspaceId: params.workspaceId,
      targetUserId: params.actor.id,
      labelId: params.labelId,
      resourceType: params.resourceType,
      resourceId: params.resourceId,
      userId: params.actor.id,
    })
  }

  private async assertResourceAccess(
    client: PoolClient,
    actor: LabelActor,
    workspaceId: string,
    resourceType: LabelableResourceType,
    resourceId: string
  ): Promise<void> {
    if (resourceType === LabelableResourceTypes.STREAM) {
      if (await this.canReachStream(client, actor, workspaceId, resourceId)) return
    } else if (resourceType === LabelableResourceTypes.MESSAGE) {
      if (await this.canReachMessage(client, actor, workspaceId, resourceId)) return
    }
    throw new HttpError("Resource not found", { status: 404, code: "RESOURCE_NOT_FOUND" })
  }

  private async canReachMessage(
    client: PoolClient,
    actor: LabelActor,
    workspaceId: string,
    messageId: string
  ): Promise<boolean> {
    const streamId = (await MessageRepository.findStreamIdsByIds(client, workspaceId, [messageId])).get(messageId)
    if (!streamId) return false
    return this.canReachStream(client, actor, workspaceId, streamId)
  }

  private async canReachStream(
    client: PoolClient,
    actor: LabelActor,
    workspaceId: string,
    streamId: string
  ): Promise<boolean> {
    if (actor.type === LabelActorTypes.BOT) {
      return this.botChannelService.isStreamAccessibleForBot(workspaceId, actor.id, streamId)
    }
    const accessible = await listAccessibleStreamIds(client, workspaceId, actor.id, [streamId])
    return accessible.has(streamId)
  }

  private async accessibleStreamIds(
    workspaceId: string,
    actor: LabelActor,
    candidateIds: string[]
  ): Promise<Set<string>> {
    if (actor.type === LabelActorTypes.BOT) {
      const granted = new Set(await this.botChannelService.getAccessibleStreamIdsForBot(workspaceId, actor.id))
      return new Set(candidateIds.filter((id) => granted.has(id)))
    }
    return listAccessibleStreamIds(this.pool, workspaceId, actor.id, candidateIds)
  }
}
