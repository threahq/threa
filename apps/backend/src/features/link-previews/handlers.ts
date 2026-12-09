import type { Request, Response, NextFunction } from "express"
import { z } from "zod"
import { LINK_FAVICON_HOST_MAX_LENGTH } from "@threahq/types"
import { HttpError } from "../../lib/errors"
import { validateRequest } from "@threahq/backend-common"
import { setUntrustedContentHeaders } from "../../lib/untrusted-content"
import type { LinkPreviewService } from "./service"
import type { LinkFaviconService } from "./favicon-service"

interface HandlerDeps {
  linkPreviewService: LinkPreviewService
  linkFaviconService: LinkFaviconService
}

const resolveByUrlQuerySchema = z.object({ url: z.string().url() })

const faviconParamsSchema = z.object({
  workspaceId: z.string(),
  host: z
    .string()
    .max(LINK_FAVICON_HOST_MAX_LENGTH)
    .regex(/^[\x21-\x7e]+$/),
})

export function createLinkPreviewHandlers(deps: HandlerDeps) {
  const { linkPreviewService, linkFaviconService } = deps

  return {
    async getForMessage(req: Request, res: Response, next: NextFunction) {
      try {
        const { workspaceId, messageId } = req.params
        const userId = req.user!.id

        const previews = await linkPreviewService.getPreviewsForMessage(workspaceId, messageId)
        const dismissals = await linkPreviewService.getDismissals(workspaceId, userId, [messageId])

        const result = previews.map((p) => ({
          ...p,
          dismissed: dismissals.has(`${messageId}:${p.id}`),
        }))

        res.json({ previews: result })
      } catch (err) {
        next(err)
      }
    },

    async dismiss(req: Request, res: Response, next: NextFunction) {
      try {
        const { workspaceId, messageId, linkPreviewId } = req.params
        const userId = req.user!.id

        await linkPreviewService.dismiss(workspaceId, userId, messageId, linkPreviewId)
        res.json({ ok: true })
      } catch (err) {
        next(err)
      }
    },

    async resolveInAppLink(req: Request, res: Response, next: NextFunction) {
      try {
        const { workspaceId, linkPreviewId } = req.params
        const userId = req.user!.id

        const data = await linkPreviewService.resolveInAppLink(workspaceId, userId, linkPreviewId)
        if (!data) {
          res.status(404).json({ error: "Not found" })
          return
        }

        res.json(data)
      } catch (err) {
        next(err)
      }
    },

    async resolveInAppLinkByUrl(req: Request, res: Response, next: NextFunction) {
      try {
        const { workspaceId } = req.params
        const userId = req.user!.id

        const parsed = resolveByUrlQuerySchema.safeParse(req.query)
        if (!parsed.success) {
          throw new HttpError("Invalid url", { status: 400, code: "VALIDATION_ERROR" })
        }

        const data = await linkPreviewService.resolveInAppLinkByUrl(workspaceId, userId, parsed.data.url)
        if (!data) {
          res.status(404).json({ error: "Not found" })
          return
        }

        res.json(data)
      } catch (err) {
        next(err)
      }
    },

    async getFavicon(req: Request, res: Response, next: NextFunction) {
      try {
        const { workspaceId, host } = validateRequest(faviconParamsSchema, req.params)

        const icon = await linkFaviconService.getIcon(workspaceId, req.user!.id, host)
        if (!icon) {
          res.set("Cache-Control", "no-store")
          res.status(404).json({ error: "Not found" })
          return
        }

        res.set("Cache-Control", "private, max-age=604800")
        setUntrustedContentHeaders(res)
        res.set("Content-Type", icon.contentType)
        res.status(200).send(Buffer.from(icon.bytes))
      } catch (err) {
        next(err)
      }
    },
  }
}
