import type { Request, Response } from "express"
import { ingestBatchSchema, type IngestOffContainersResponse } from "@threahq/types"
import { principalOf } from "../auth/middleware"
import { parseRequest } from "../validation"
import type { IngestService } from "./service"

export function createIngestHandlers(deps: { ingestService: IngestService }) {
  return {
    async applyBatch(req: Request, res: Response) {
      const { ops } = parseRequest(ingestBatchSchema, req.body, "body")
      res.json(await deps.ingestService.applyBatch(principalOf(req, "integration"), ops))
    },

    async listOffContainers(req: Request, res: Response) {
      const externalIds = await deps.ingestService.listOffContainers(principalOf(req, "integration"))
      res.json({ externalIds } satisfies IngestOffContainersResponse)
    },
  }
}
