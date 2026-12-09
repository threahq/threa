import type { Request, Response, NextFunction } from "express"
import { HttpError } from "@threahq/backend-common"
import type { BackofficeService } from "./service"

interface Dependencies {
  backofficeService: BackofficeService
}

export function createPlatformAdminMiddleware({ backofficeService }: Dependencies) {
  return async function requirePlatformAdmin(req: Request, _res: Response, next: NextFunction) {
    const workosUserId = req.workosUserId
    if (!workosUserId) {
      return next(new HttpError("Not authenticated", { status: 401, code: "NOT_AUTHENTICATED" }))
    }

    const allowed = await backofficeService.isPlatformAdmin(workosUserId)
    if (!allowed) {
      return next(new HttpError("Not authorized for backoffice", { status: 403, code: "NOT_PLATFORM_ADMIN" }))
    }

    next()
  }
}
