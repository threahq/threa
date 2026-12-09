import type { Request, Response } from "express"
import type { Pool } from "pg"
import { z } from "zod"
import { AuthorTypes, type DelegationSummary, type ListDelegationsResponse } from "@threahq/types"
import { HttpError } from "../../lib/errors"
import { validateRequest } from "@threahq/backend-common"
import { checkStreamAccess } from "../streams"
import type { DelegationService } from "./service"
import type { DelegatedTaskWithEvent } from "./repository"

interface Dependencies {
  pool: Pool
  delegationService: DelegationService
}

const listDelegationsQuerySchema = z.object({
  streamId: z.string().min(1),
})

function toSummary(delegation: DelegatedTaskWithEvent): DelegationSummary {
  return {
    id: delegation.id,
    streamId: delegation.streamId,
    title: delegation.title,
    status: delegation.status,
    claimedByLabel: delegation.claimedByLabel,
    resultMessageId: delegation.resultMessageId,
    statusNote: delegation.statusNote,
    createdEventId: delegation.createdEventId,
    createdAt: delegation.createdAt.toISOString(),
    statusChangedAt: delegation.statusChangedAt.toISOString(),
  }
}

export function createDelegationHandlers({ pool, delegationService }: Dependencies) {
  return {
    async list(req: Request, res: Response) {
      const userId = req.user!.id
      const workspaceId = req.workspaceId!
      const { streamId } = validateRequest(listDelegationsQuerySchema, req.query)

      const access = await checkStreamAccess(pool, streamId, workspaceId, userId)
      if (!access) {
        throw new HttpError("Stream not found", { status: 404, code: "STREAM_NOT_FOUND" })
      }

      const delegations = await delegationService.listByStream({ workspaceId, streamId })
      const response: ListDelegationsResponse = { delegations: delegations.map(toSummary) }
      res.json(response)
    },

    async get(req: Request, res: Response) {
      const userId = req.user!.id
      const workspaceId = req.workspaceId!
      const id = req.params.id!

      const delegation = await delegationService.getByIdWithEvent({ workspaceId, id })
      if (!delegation) {
        throw new HttpError("Delegation not found", { status: 404, code: "DELEGATION_NOT_FOUND" })
      }

      const access = await checkStreamAccess(pool, delegation.streamId, workspaceId, userId)
      if (!access) {
        throw new HttpError("Delegation not found", { status: 404, code: "DELEGATION_NOT_FOUND" })
      }

      res.json(toSummary(delegation))
    },

    async requeue(req: Request, res: Response) {
      const userId = req.user!.id
      const workspaceId = req.workspaceId!
      const id = req.params.id!
      const delegation = await delegationService.getById({ workspaceId, id })
      if (!delegation || !(await checkStreamAccess(pool, delegation.streamId, workspaceId, userId))) {
        throw new HttpError("Delegation not found", { status: 404, code: "DELEGATION_NOT_FOUND" })
      }
      const reopened = await delegationService.requeue({
        workspaceId,
        id,
        streamId: delegation.streamId,
        requeuedBy: { actorId: userId, actorType: AuthorTypes.USER },
      })
      res.json({ requeued: reopened !== null })
    },

    async cancel(req: Request, res: Response) {
      const userId = req.user!.id
      const workspaceId = req.workspaceId!
      const id = req.params.id!

      const delegation = await delegationService.getById({ workspaceId, id })
      if (!delegation) {
        throw new HttpError("Delegation not found", { status: 404, code: "DELEGATION_NOT_FOUND" })
      }

      const access = await checkStreamAccess(pool, delegation.streamId, workspaceId, userId)
      if (!access) {
        throw new HttpError("Delegation not found", { status: 404, code: "DELEGATION_NOT_FOUND" })
      }

      const cancelled = await delegationService.cancel({
        workspaceId,
        id,
        streamId: delegation.streamId,
        cancelledBy: { actorId: userId, actorType: AuthorTypes.USER },
      })

      res.json({ cancelled: cancelled !== null })
    },

    async markDone(req: Request, res: Response) {
      const userId = req.user!.id
      const workspaceId = req.workspaceId!
      const id = req.params.id!

      const delegation = await delegationService.getById({ workspaceId, id })
      if (!delegation) {
        throw new HttpError("Delegation not found", { status: 404, code: "DELEGATION_NOT_FOUND" })
      }

      const access = await checkStreamAccess(pool, delegation.streamId, workspaceId, userId)
      if (!access) {
        throw new HttpError("Delegation not found", { status: 404, code: "DELEGATION_NOT_FOUND" })
      }

      const done = await delegationService.markDone({
        workspaceId,
        id,
        streamId: delegation.streamId,
        completedBy: { actorId: userId, actorType: AuthorTypes.USER },
      })

      res.json({ completed: done !== null })
    },
  }
}
