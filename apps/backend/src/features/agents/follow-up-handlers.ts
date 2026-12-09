import type { Request, Response } from "express"
import type { Pool } from "pg"
import { AuthorTypes } from "@threahq/types"
import { HttpError } from "../../lib/errors"
import { checkStreamAccess } from "../streams"
import type { AgentFollowUpService } from "./follow-up-service"

interface Dependencies {
  pool: Pool
  agentFollowUpService: AgentFollowUpService
}

export function createAgentFollowUpHandlers({ pool, agentFollowUpService }: Dependencies) {
  return {
    async cancel(req: Request, res: Response) {
      const userId = req.user!.id
      const workspaceId = req.workspaceId!
      const id = req.params.id!

      const followUp = await agentFollowUpService.getById({ workspaceId, followUpId: id })
      if (!followUp) {
        throw new HttpError("Follow-up not found", { status: 404, code: "FOLLOW_UP_NOT_FOUND" })
      }

      const access = await checkStreamAccess(pool, followUp.streamId, workspaceId, userId)
      if (!access) {
        throw new HttpError("Follow-up not found", { status: 404, code: "FOLLOW_UP_NOT_FOUND" })
      }

      const cancelled = await agentFollowUpService.cancel({
        workspaceId,
        id,
        streamId: followUp.streamId,
        cancelledBy: { actorId: userId, actorType: AuthorTypes.USER },
      })

      res.json({ cancelled: cancelled !== null })
    },
  }
}
