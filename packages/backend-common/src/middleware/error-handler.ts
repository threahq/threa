import type { Request, Response, NextFunction } from "express"
import { HttpError, safeErrorCode } from "../errors"
import { logger } from "../logger"
import type { AnalyticsReporter } from "../posthog/reporter"
import { redactHookSecret } from "./request-log"

/**
 * `/api/streams/stream_01H.../messages` becomes `/api/streams/:id/messages`.
 * Error reports leave the region before anyone has consented to anything, so
 * the path must not carry entity ids. Any segment that is not lowercase-kebab
 * is an id, which fails closed: every prefixed ULID (INV-2) holds `_` and
 * uppercase, and no route here has a free-text segment.
 */
const ROUTE_SEGMENT = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

export function sanitizeRoutePath(path: string): string {
  return redactHookSecret(path)
    .split("/")
    .map((segment) => (segment === "" || ROUTE_SEGMENT.test(segment) ? segment : ":id"))
    .join("/")
}

/** The `type`s body-parser 2 and its raw-body reader put on the 4xx errors they throw. */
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

/**
 * A body-parser failure: one of its known `type`s with a 4xx `status`. Its message can quote the raw body, so the
 * answer is fixed text and the failure is the client's, never reported.
 */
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

/**
 * Shared error middleware. Always returns JSON so API clients never have to
 * fall back to parsing Express' HTML error pages for unexpected failures.
 * Known `HttpError`s carry their own status/code; everything else is logged,
 * reported, and surfaced as a 500.
 *
 * `isAnonymous` marks requests whose failures must not link to anyone: they
 * are still logged and reported, with the route template, method and error
 * code only, never the caller's identity, the raw error or its message.
 */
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
