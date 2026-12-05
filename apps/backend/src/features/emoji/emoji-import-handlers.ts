import type { Request, Response } from "express"
import { z } from "zod"
import { EMOJI_IMPORT_MAX_ITEMS } from "@threahq/types"
import { validateRequest } from "../../lib/validation"
import type { EmojiImportService } from "./emoji-import-service"

const createImportSchema = z.object({ url: z.string().min(1) })
const importParamsSchema = z.object({ importId: z.string().min(1) })
const confirmSchema = z.object({
  items: z
    .array(z.object({ emojiId: z.string().min(1), name: z.string() }))
    .min(1)
    .max(EMOJI_IMPORT_MAX_ITEMS)
    .refine((items) => new Set(items.map((item) => item.emojiId)).size === items.length, {
      message: "Each item can be confirmed once",
    }),
})

export function createEmojiImportHandlers({ emojiImportService }: { emojiImportService: EmojiImportService }) {
  return {
    async create(req: Request, res: Response) {
      const { url } = validateRequest(createImportSchema, req.body)
      const emojiImport = await emojiImportService.create({
        workspaceId: req.workspaceId!,
        userId: req.user!.id,
        role: req.user!.role,
        url,
      })
      res.status(201).json({ import: emojiImport })
    },

    async get(req: Request, res: Response) {
      const { importId } = validateRequest(importParamsSchema, req.params)
      res.json(await emojiImportService.get({ workspaceId: req.workspaceId!, userId: req.user!.id, importId }))
    },

    async confirm(req: Request, res: Response) {
      const { importId } = validateRequest(importParamsSchema, req.params)
      const { items } = validateRequest(confirmSchema, req.body)
      res.json(
        await emojiImportService.confirm({
          workspaceId: req.workspaceId!,
          userId: req.user!.id,
          role: req.user!.role,
          importId,
          items,
        })
      )
    },
  }
}
