import type { NextFunction, Request, RequestHandler, Response } from "express"
import type { AuthLogService } from "./service"

export function createBackofficeAuditMiddleware(authLogService: AuthLogService): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    const path = req.path
    let fired = false
    const record = (aborted: boolean) => {
      if (fired) return
      fired = true
      void authLogService.recordBackofficeRequest({
        workosUserId: req.workosUserId ?? null,
        email: req.authUser?.email ?? null,
        ip: req.ip ?? null,
        userAgent: typeof req.headers["user-agent"] === "string" ? req.headers["user-agent"] : null,
        outcome: res.statusCode >= 400 ? "denied" : "success",
        detail: aborted
          ? { method: req.method, path, status: res.statusCode, aborted: true }
          : { method: req.method, path, status: res.statusCode },
      })
    }
    res.on("finish", () => record(false))
    res.on("close", () => record(!res.writableFinished))
    next()
  }
}
