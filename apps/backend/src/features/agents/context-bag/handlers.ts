import type { Request, Response } from "express"
import type { Pool } from "pg"
import type { AI } from "@threahq/agent-runtime"
import type { ContextIntent } from "@threahq/types"
import { validateRequest } from "@threahq/backend-common"
import { fetchStreamBagOnOneConnection } from "./fetch-stream-bag"
import * as precomputeService from "./precompute-service"
import { contextBagSchema } from "./schemas"

interface Dependencies {
  pool: Pool
  ai: AI
}

const precomputeSchema = contextBagSchema

export function createContextBagHandlers({ pool, ai }: Dependencies) {
  return {
    async precompute(req: Request, res: Response) {
      const userId = req.user!.id
      const workspaceId = req.workspaceId!

      const { intent, refs } = validateRequest(precomputeSchema, req.body)
      const results = await precomputeService.precomputeRefSummaries(
        { pool, ai },
        { workspaceId, userId, intent: intent as ContextIntent, refs }
      )

      res.json({ refs: results })
    },

    async getStreamBag(req: Request, res: Response) {
      const userId = req.user!.id
      const workspaceId = req.workspaceId!
      const { streamId } = req.params

      const result = await fetchStreamBagOnOneConnection(pool, { workspaceId, streamId, userId })

      res.json(result)
    },
  }
}
