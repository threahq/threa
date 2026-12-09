import type { Response } from "express"

export function setUntrustedContentHeaders(res: Response): void {
  res.set("X-Content-Type-Options", "nosniff")
  res.set("Content-Security-Policy", "sandbox")
}
