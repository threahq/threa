import { createHash } from "crypto"
import type { NextFunction, Request, RequestHandler, Response } from "express"
import { HttpError } from "@threahq/backend-common"
import { IDEMPOTENCY_KEY_HEADER, IDEMPOTENT_REPLAYED_HEADER } from "@threahq/types"
import {
  acceptsIdempotencyKey,
  apiVersions,
  requestSha256,
  type IdempotencyService,
  type OperationId,
  type PublicApiRoute,
} from "../features/public-api"
import { logger } from "../lib/logger"

const IDEMPOTENCY_KEY_PATTERN = /^[\x20-\x7E]{1,255}$/

function credentialOf(req: Request): string {
  if (req.userApiKey) return `user_key:${req.userApiKey.id}`
  if (req.botApiKey) return `bot_key:${req.botApiKey.id}`
  if (req.sandboxSession) return `sandbox:${req.sandboxSession.id}`
  if (req.sessionPermissions && req.user) return `session:${req.user.id}`
  throw new HttpError("No API key context", { status: 401, code: "UNAUTHORIZED" })
}

function fingerprint(req: Request, operationId: OperationId): string {
  const version = req.apiVersion ?? apiVersions.CURRENT_API_VERSION
  return createHash("sha256")
    .update(`${operationId}:${version}:${requestSha256(req)}`)
    .digest("hex")
}

export function createIdempotencyMiddleware(
  idempotencyService: IdempotencyService,
  route: Pick<PublicApiRoute, "method" | "requestIn" | "operationId">
): RequestHandler[] {
  if (!acceptsIdempotencyKey(route)) return []

  return [
    async function idempotency(req: Request, res: Response, next: NextFunction): Promise<void> {
      const key = req.header(IDEMPOTENCY_KEY_HEADER)
      if (key === undefined) return next()
      if (!IDEMPOTENCY_KEY_PATTERN.test(key)) {
        throw new HttpError(`${IDEMPOTENCY_KEY_HEADER} must be 1 to 255 printable ASCII characters`, {
          status: 400,
          code: "INVALID_IDEMPOTENCY_KEY",
        })
      }

      const request = {
        workspaceId: req.workspaceId!,
        credential: credentialOf(req),
        key,
        credentialSecret: req.headers.authorization ?? "",
        fingerprint: fingerprint(req, route.operationId),
      }
      const started = await idempotencyService.start(request)

      if (started.kind === "replay") {
        const { status, location, body } = started.outcome
        res.status(status)
        if (location) res.setHeader("Location", location)
        res.setHeader(IDEMPOTENT_REPLAYED_HEADER, "true")
        if (body === null) res.end()
        else res.json(body)
        return
      }

      const json = res.json.bind(res)
      const end = res.end
      let settled = false
      const settle = (body: unknown, send: () => void) => {
        settled = true
        const location = res.getHeader("Location")
        idempotencyService
          .finish(request, started.claimToken, {
            status: res.statusCode,
            location: typeof location === "string" ? location : null,
            body,
          })
          .catch((err: unknown) => {
            logger.error({ err, operationId: route.operationId }, "Failed to record the idempotent response")
          })
          .finally(send)
      }
      res.json = (body: unknown) => {
        if (settled) return json(body)
        settle(body ?? null, () => json(body))
        return res
      }
      res.end = function (this: Response, ...args: unknown[]) {
        if (settled) return end.apply(res, args as Parameters<Response["end"]>)
        settle(null, () => end.apply(res, args as Parameters<Response["end"]>))
        return res
      } as Response["end"]
      next()
    },
  ]
}
