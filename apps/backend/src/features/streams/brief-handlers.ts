import { z } from "zod"
import type { Request, Response } from "express"
import type { Pool } from "pg"
import { AuthorTypes, StreamTypes } from "@threahq/types"
import { HttpError, StreamNotFoundError } from "../../lib/errors"
import { validateRequest } from "@threahq/backend-common"
import { checkStreamAccess, userReadsDocWithoutGrant } from "./access"
import { resolveBriefStreamId, type StreamBriefService } from "./brief-service"

interface Dependencies {
  pool: Pool
  streamBriefService: StreamBriefService
}

const putBriefSchema = z.object({
  content: z.string(),
  version: z.number().int().min(0).max(2_147_483_647),
})

export function createStreamBriefHandlers({ pool, streamBriefService }: Dependencies) {
  return {
    async get(req: Request, res: Response) {
      const userId = req.user!.id
      const workspaceId = req.workspaceId!
      const streamId = req.params.streamId!

      const stream = await checkStreamAccess(pool, streamId, workspaceId, userId)
      if (!stream) throw new StreamNotFoundError()
      const briefStreamId = resolveBriefStreamId(stream)
      if (stream.type === StreamTypes.DOC && !(await userReadsDocWithoutGrant(pool, stream, workspaceId, userId))) {
        throw new StreamNotFoundError()
      }

      const brief = await streamBriefService.get({ workspaceId, streamId: briefStreamId })
      res.json({ brief })
    },

    async put(req: Request, res: Response) {
      const userId = req.user!.id
      const workspaceId = req.workspaceId!
      const streamId = req.params.streamId!
      const { content, version } = validateRequest(putBriefSchema, req.body)

      const stream = await checkStreamAccess(pool, streamId, workspaceId, userId)
      if (!stream) throw new StreamNotFoundError()

      const briefStreamId = resolveBriefStreamId(stream)
      const result = await streamBriefService.update({
        workspaceId,
        streamId: briefStreamId,
        content,
        expectedVersion: version,
        updatedByKind: AuthorTypes.USER,
        updatedById: userId,
        principal: { kind: "user", userId },
        requestedStreamId: streamId,
      })

      if (result.outcome === "version_conflict") {
        throw new HttpError("Brief was modified by someone else", {
          status: 409,
          code: "BRIEF_VERSION_CONFLICT",
          details: { current: result.current },
        })
      }

      res.json({ brief: result.brief })
    },
  }
}
