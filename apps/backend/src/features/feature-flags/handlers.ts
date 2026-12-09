import type { NextFunction, Request, Response } from "express"
import { z } from "zod"
import { FEATURE_FLAG_SCOPES } from "@threahq/types"
import { HttpError } from "../../lib/errors"
import type { FeatureFlagService } from "./service"

const syncSchema = z.object({
  workspaceId: z.string().min(1),
  subjectType: z.enum(FEATURE_FLAG_SCOPES),
  subjectId: z.string().min(1),
  overrides: z.record(z.string().min(1), z.string().min(1)),
})

interface Dependencies {
  featureFlagService: FeatureFlagService
}

export function createFeatureFlagHandlers({ featureFlagService }: Dependencies) {
  return {
    async sync(req: Request, res: Response, next: NextFunction) {
      const result = syncSchema.safeParse(req.body)
      if (!result.success) {
        next(new HttpError("Invalid request body", { status: 400, code: "VALIDATION_ERROR" }))
        return
      }

      await featureFlagService.applySync(result.data)
      res.status(204).end()
    },
  }
}
