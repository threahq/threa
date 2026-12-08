import type { Request, Response } from "express"
import { ingestBatchSchema, type IngestOffContainersResponse } from "@threahq/types"
import { principalOf } from "../auth/middleware"
import { validateRequest } from "@threahq/backend-common"
import { invalidRequest } from "../validation"
import type { IngestService } from "./service"

export function createIngestHandlers(deps: { ingestService: IngestService }) {
  return {
    async applyBatch(req: Request, res: Response) {
      const { ops } = validateRequest(ingestBatchSchema, req.body, invalidRequest("body"))
      res.json(await deps.ingestService.applyBatch(principalOf(req, "integration"), ops))
    },

    async listOffContainers(req: Request, res: Response) {
      const externalIds = await deps.ingestService.listOffContainers(principalOf(req, "integration"))
      res.json({ externalIds } satisfies IngestOffContainersResponse)
    },
  }
}
