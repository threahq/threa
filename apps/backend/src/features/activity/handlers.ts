import type { Request, Response } from "express"
import { z } from "zod"
import { optionalQueryString, validateRequest } from "@threahq/backend-common"
import type { ActivityService } from "./service"

const DEFAULT_FEED_LIMIT = 50

function feedLimit(raw: unknown): number {
  const requested = raw ? Number(raw) : DEFAULT_FEED_LIMIT
  return Number.isFinite(requested) ? Math.min(Math.max(requested, 1), 100) : DEFAULT_FEED_LIMIT
}

const queryFlag = z
  .unknown()
  .optional()
  .transform((value) => value === "true")

export const activityFeedQuerySchema = z.object({
  limit: z.unknown().optional().transform(feedLimit),
  cursor: optionalQueryString,
  unreadOnly: queryFlag,
  mineOnly: queryFlag,
  othersOnly: queryFlag,
})

interface Dependencies {
  activityService: ActivityService
}

export function createActivityHandlers({ activityService }: Dependencies) {
  return {
    async list(req: Request, res: Response) {
      const userId = req.user!.id
      const workspaceId = req.workspaceId!

      const activities = await activityService.listFeed(
        userId,
        workspaceId,
        validateRequest(activityFeedQuerySchema, req.query)
      )

      res.json({ activities })
    },

    async markAllAsRead(req: Request, res: Response) {
      const userId = req.user!.id
      const workspaceId = req.workspaceId!

      await activityService.markAllAsRead(userId, workspaceId)

      res.json({ ok: true })
    },

    async markOneAsRead(req: Request, res: Response) {
      const userId = req.user!.id
      const workspaceId = req.workspaceId!
      const activityId = req.params.id

      await activityService.markAsRead(userId, workspaceId, activityId)

      res.json({ ok: true })
    },
  }
}
