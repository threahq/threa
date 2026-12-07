import { timingSafeEqual } from "crypto"
import type { NextFunction, Request, Response } from "express"
import { INTERNAL_API_KEY_HEADER } from "@threahq/types"
import { HttpError } from "../errors"
import { logger } from "../logger"

export { INTERNAL_API_KEY_HEADER }

/**
 * The shape of what arrived in place of the key, never the key. A header that
 * is neither absent nor one string has been seen once, from a caller that sent
 * the right key once. A runtime may also join a repeated header into one
 * string, so every refusal says how often the name was on the wire.
 */
function describeProvided(req: Request, provided: unknown) {
  if (provided === undefined) return { header: "absent" }
  const name = INTERNAL_API_KEY_HEADER.toLowerCase()
  const timesOnWire = req.rawHeaders.filter((raw, index) => index % 2 === 0 && raw.toLowerCase() === name).length
  if (typeof provided === "string") {
    return { header: "different", providedLength: Buffer.byteLength(provided), timesOnWire }
  }
  return {
    header: Array.isArray(provided) ? "repeated" : typeof provided,
    providedLengths: Array.isArray(provided) ? provided.map((value) => String(value).length) : undefined,
    timesOnWire,
  }
}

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
    logger.warn(
      { method: req.method, path: req.path, ...describeProvided(req, provided), expectedLength: expectedBuf.length },
      "Internal API key refused"
    )
    next(new HttpError("Invalid or missing internal API key", { status: 401, code: "UNAUTHORIZED" }))
  }
}
