import type { NextFunction, Request, Response } from "express"
import ipaddr from "ipaddr.js"

export function isInternalNetworkIp(rawIp: string): boolean {
  if (!rawIp) return false

  const normalized = rawIp.replace(/^::ffff:/, "")

  if (!ipaddr.isValid(normalized)) return false

  const parsed = ipaddr.parse(normalized)
  const range = parsed.range()
  return (
    range === "loopback" ||
    range === "private" ||
    range === "linkLocal" ||
    range === "uniqueLocal" ||
    range === "carrierGradeNat"
  )
}

export function createOpsAccessMiddleware() {
  return function opsAccessMiddleware(req: Request, res: Response, next: NextFunction): void {
    const peerIp = req.socket.remoteAddress ?? ""
    if (isInternalNetworkIp(peerIp)) {
      return next()
    }

    res.status(403).json({ error: "Ops endpoint is restricted" })
  }
}
