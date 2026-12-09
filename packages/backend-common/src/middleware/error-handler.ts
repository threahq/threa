import type { Request, Response, NextFunction } from "express"
import { HttpError, safeErrorCode } from "../errors"
import { logger } from "../logger"
import type { AnalyticsReporter } from "../posthog/reporter"
import { redactHookSecret } from "./request-log"

const ROUTE_SEGMENT = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

export function sanitizeRoutePath(path: string): string {
  return redactHookSecret(path)
    .split("/")
    .map((segment) => (segment === "" || ROUTE_SEGMENT.test(segment) ? segment : ":id"))
    .join("/")
}

const BODY_PARSER_CLIENT_ERROR_TYPES: ReadonlySet<string> = new Set([
  "charset.unsupported",
  "encoding.unsupported",
  "entity.parse.failed",
  "entity.too.large",
  "entity.verify.failed",
  "parameters.too.many",
  "querystring.parse.rangeError",
  "request.aborted",
  "request.size.invalid",
])

function bodyParserFailure(err: Error): HttpError | null {
  const { type, status } = err as { type?: unknown; status?: unknown }
  if (typeof type !== "string" || !BODY_PARSER_CLIENT_ERROR_TYPES.has(type)) return null
  if (typeof status !== "number" || status < 400 || status >= 500) return null
  if (type === "entity.too.large")
    return new HttpError("Request body is too large", { status, code: "PAYLOAD_TOO_LARGE" })
  if (type === "entity.parse.failed") {
    return new HttpError("Request body is not valid JSON", { status, code: "INVALID_PAYLOAD" })
  }
  return new HttpError("Request body could not be read", { status, code: "INVALID_PAYLOAD" })
}

export function createErrorHandler(deps: {
  analyticsReporter: AnalyticsReporter
  isAnonymous?: (req: Request) => boolean
}) {
  return function errorHandler(thrown: Error, req: Request, res: Response, _next: NextFunction): void {
    const err = bodyParserFailure(thrown) ?? thrown
    if (err instanceof HttpError) {
      // INV-32-allow: the shared error formatter
      res.status(err.status).json({
        error: err.message,
        code: err.code,
        ...(err.details !== undefined && { details: err.details }),
      })
      return
    }

    if (deps.isAnonymous?.(req)) {
      const errorCode = safeErrorCode(err)
      const path = sanitizeRoutePath(req.path)
      deps.analyticsReporter.captureException(new Error(`Unhandled error (${errorCode ?? "no code"})`), {
        properties: { path, method: req.method, status_code: 500, error_code: errorCode },
      })
      logger.error({ path, method: req.method, errorCode }, "Unhandled error")
    } else {
      deps.analyticsReporter.captureException(err, {
        ...(req.authUser?.id !== undefined && { distinctId: req.authUser.id }),
        properties: { path: sanitizeRoutePath(req.path), method: req.method, status_code: 500 },
      })
      logger.error({ err, path: redactHookSecret(req.path), method: req.method }, "Unhandled error")
    }
    // INV-32-allow: the shared error formatter
    res.status(500).json({ error: "Internal server error", code: "INTERNAL_ERROR" })
  }
}
