import type { Request, Response } from "express"
import { z } from "zod/v4"
import { HttpError, validateRequest } from "@threahq/backend-common"
import { VISIBILITY_OPTIONS, streamConnectionIdSchema, streamConnectionTokenSchema } from "@threahq/types"
import { invalidRequest } from "../../lib/validation"
import type { StreamConnectionService } from "./service"

const idSchema = z.string().min(1).max(64)

const createInviteSchema = z.object({
  hostWorkspaceId: idSchema,
  hostStreamId: idSchema,
  invitedBy: idSchema,
})
const revokeSchema = z.object({ hostWorkspaceId: idSchema })
const disconnectSchema = z.object({ workspaceId: idSchema })
const acceptSchema = z.object({
  token: streamConnectionTokenSchema,
  partnerWorkspaceId: idSchema,
  visibility: z.enum(VISIBILITY_OPTIONS),
  acceptedBy: idSchema,
})
const lookupSchema = z.object({ token: streamConnectionTokenSchema })
const listSchema = z.object({
  workspaceId: idSchema,
  streamId: idSchema,
  includeIds: z.array(streamConnectionIdSchema),
})

interface Dependencies {
  streamConnectionService: StreamConnectionService
}

export function createStreamConnectionHandlers({ streamConnectionService }: Dependencies) {
  return {
    async createInvite(req: Request, res: Response) {
      const body = validateRequest(createInviteSchema, req.body, invalidRequest)
      res.status(201).json(await streamConnectionService.createInvite(body))
    },

    async revokeInvite(req: Request, res: Response) {
      const body = validateRequest(revokeSchema, req.body, invalidRequest)
      const connectionId = validateRequest(streamConnectionIdSchema, req.params.id, invalidRequest)
      res.json({ snapshot: await streamConnectionService.revokeInvite({ connectionId, ...body }) })
    },

    async disconnect(req: Request, res: Response) {
      const body = validateRequest(disconnectSchema, req.body, invalidRequest)
      const connectionId = validateRequest(streamConnectionIdSchema, req.params.id, invalidRequest)
      res.json({ snapshot: await streamConnectionService.disconnect({ connectionId, ...body }) })
    },

    async accept(req: Request, res: Response) {
      const body = validateRequest(acceptSchema, req.body, invalidRequest)
      res.json({ snapshot: await streamConnectionService.accept(body) })
    },

    async list(req: Request, res: Response) {
      const body = validateRequest(listSchema, req.body, invalidRequest)
      res.json({ snapshots: await streamConnectionService.listForWorkspace(body) })
    },

    /** Session-authenticated: the invite page before the user picks a workspace. */
    async lookup(req: Request, res: Response) {
      res.setHeader("Cache-Control", "no-store")
      if (!req.workosUserId) throw new HttpError("Not authenticated", { status: 401, code: "NOT_AUTHENTICATED" })
      const query = validateRequest(lookupSchema, req.query, invalidRequest)
      res.json(await streamConnectionService.lookup(query.token, req.workosUserId))
    },
  }
}
