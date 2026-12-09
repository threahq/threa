import type { Request, Response } from "express"
import { z } from "zod"
import { HttpError, validateRequest } from "@threahq/backend-common"
import { MEMORY_MODES } from "@threahq/types"
import { principalOf } from "../auth/middleware"
import { invalidRequest } from "../validation"
import type { ChannelService } from "./service"

const channelParamsSchema = z.object({ workspaceId: z.string(), channelId: z.string().min(1) })
const setMemoryModeSchema = z.object({ memoryMode: z.enum(MEMORY_MODES) })

export function createChannelHandlers(deps: { channelService: ChannelService }) {
  const { channelService } = deps
  return {
    async list(req: Request, res: Response) {
      res.json({ data: await channelService.list(principalOf(req, "user")) })
    },

    async setMemoryMode(req: Request, res: Response) {
      const { channelId } = validateRequest(channelParamsSchema, req.params, invalidRequest("params"))
      const { memoryMode } = validateRequest(setMemoryModeSchema, req.body, invalidRequest("body"))
      const channel = await channelService.setMemoryMode(principalOf(req, "user"), channelId, memoryMode)
      if (!channel) throw new HttpError("Channel not found", { status: 404, code: "NOT_FOUND" })
      res.json({ data: channel })
    },
  }
}
