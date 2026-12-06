import { timingSafeEqual } from "crypto"
import type { NextFunction, Request, Response } from "express"
import { INTERNAL_API_KEY_HEADER } from "@threahq/types"
import { HttpError } from "../errors"
import { logger } from "../logger"

export { INTERNAL_API_KEY_HEADER }

/**
 * Middleware that validates inter-service requests using a shared secret.
 * Uses timing-safe comparison to prevent side-channel leakage.
 */
export function createInternalAuthMiddleware(internalApiKey: string) {
  const expectedBuf = Buffer.from(internalApiKey)

  return function internalAuthMiddleware(req: Request, res: Response, next: NextFunction): void {
    const provided = req.headers[INTERNAL_API_KEY_HEADER.toLowerCase()]
    const providedBuf = typeof provided === "string" ? Buffer.from(provided) : null
    if (providedBuf && expectedBuf.length === providedBuf.length && timingSafeEqual(expectedBuf, providedBuf)) {
      next()
      return
    }
    // A caller holding the right key has been refused on single requests; this says what the server received.
    logger.warn(
      {
        method: req.method,
        path: req.path,
        header: describeHeader(provided),
        providedLength: providedBuf?.length,
        expectedLength: expectedBuf.length,
      },
      "Internal API key refused"
    )
    next(new HttpError("Invalid or missing internal API key", { status: 401, code: "UNAUTHORIZED" }))
  }
}

function describeHeader(provided: string | string[] | undefined): "absent" | "repeated" | "different" {
  if (provided === undefined) return "absent"
  return typeof provided === "string" ? "different" : "repeated"
}
