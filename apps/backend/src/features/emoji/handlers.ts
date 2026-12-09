import type { Request, Response } from "express"
import { z } from "zod"
import { WORKSPACE_PERMISSION_SCOPES } from "@threahq/types"
import { HttpError } from "../../lib/errors"
import { logger } from "../../lib/logger"
import { isMissingObjectError } from "../../lib/storage/s3-client"
import { validateRequest } from "@threahq/backend-common"
import { sessionHasPermission } from "../../middleware/workspace-permission"
import type { CustomEmojiService } from "./custom-emoji-service"
import { getEmojiList } from "./emoji"

const createEmojiSchema = z.object({ name: z.string() })
const emojiParamsSchema = z.object({ emojiId: z.string().min(1) })
const removePackSchema = z.object({ url: z.string().min(1) })
const serveParamsSchema = z.object({ workspaceId: z.string().min(1), file: z.string().min(1) })

export function createEmojiHandlers({ customEmojiService }: { customEmojiService: CustomEmojiService }) {
  return {
    async list(req: Request, res: Response) {
      const custom = await customEmojiService.list(req.workspaceId!)
      res.json({ emojis: [...getEmojiList(), ...custom] })
    },

    async create(req: Request, res: Response) {
      const { name } = validateRequest(createEmojiSchema, req.body)
      if (!req.file?.buffer) {
        throw new HttpError("No image uploaded", { status: 400, code: "EMOJI_IMAGE_INVALID" })
      }
      const emoji = await customEmojiService.create({
        workspaceId: req.workspaceId!,
        userId: req.user!.id,
        role: req.user!.role,
        name,
        buffer: req.file.buffer,
      })
      res.status(201).json({ emoji })
    },

    async delete(req: Request, res: Response) {
      const { emojiId } = validateRequest(emojiParamsSchema, req.params)
      await customEmojiService.delete({
        workspaceId: req.workspaceId!,
        userId: req.user!.id,
        isAdmin: sessionHasPermission(req, WORKSPACE_PERMISSION_SCOPES.WORKSPACE_ADMIN),
        emojiId,
      })
      res.status(204).send()
    },

    async removePack(req: Request, res: Response) {
      const { url } = validateRequest(removePackSchema, req.body)
      const removedEmojiIds = await customEmojiService.deletePack({
        workspaceId: req.workspaceId!,
        userId: req.user!.id,
        isAdmin: sessionHasPermission(req, WORKSPACE_PERMISSION_SCOPES.WORKSPACE_ADMIN),
        packUrl: url,
      })
      res.json({ removedEmojiIds })
    },

    async serve(req: Request, res: Response) {
      const parsed = serveParamsSchema.safeParse(req.params)
      if (!parsed.success) return res.status(404).end()

      try {
        const stream = await customEmojiService.stream(parsed.data.workspaceId, parsed.data.file)
        if (!stream) return res.status(404).end()

        res.set("Content-Type", "image/webp")
        res.set("Cache-Control", "public, max-age=31536000, immutable")
        stream.on("error", () => {
          if (!res.headersSent) {
            res.set("Cache-Control", "no-store").status(500).end()
          } else {
            // Aborting keeps a truncated body from reading as a complete, immutably cached file.
            res.destroy()
          }
        })
        stream.pipe(res)
      } catch (err) {
        if (!isMissingObjectError(err)) logger.error({ err, ...parsed.data }, "Custom emoji file could not be opened")
        res.status(404).end()
      }
    },
  }
}
