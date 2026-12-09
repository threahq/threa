import type { Response } from "express"
import type { Readable } from "node:stream"
import { logger } from "../../lib/logger"
import { isMissingObjectError } from "../../lib/storage/s3-client"

export async function serveImmutableWebp(res: Response, open: () => Promise<Readable | null>) {
  try {
    const stream = await open()
    if (!stream) return res.status(404).end()

    res.set("Content-Type", "image/webp")
    res.set("Cache-Control", "public, max-age=31536000, immutable")
    stream.on("error", () => {
      if (!res.headersSent) {
        res.status(500).end()
      } else {
        res.destroy()
      }
    })
    stream.pipe(res)
  } catch (err) {
    if (!isMissingObjectError(err)) logger.error({ err }, "Stored image could not be opened")
    res.status(404).end()
  }
}
