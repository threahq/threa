import type { Request, Response } from "express"
import { z } from "zod"
import { CUSTOM_EMOJI_MAX_PER_WORKSPACE, EMOJI_IMPORT_MAX_ITEMS, WORKSPACE_PERMISSION_SCOPES } from "@threahq/types"
import { validateRequest } from "@threahq/backend-common"
import { sessionHasPermission } from "../../middleware/workspace-permission"
import type { EmojiImportService } from "./emoji-import-service"

const createImportSchema = z.object({ url: z.string().min(1) })
const importParamsSchema = z.object({ importId: z.string().min(1) })
/** Neither list need hold anything: a confirm of nothing still records the new files it left out as passed over. */
const confirmSchema = z.object({
  /**
   * As many as one import can hold: the files it limits itself to, and a changed file for each emoji the workspace
   * has from a pack without content ids, which the limit leaves out.
   */
  items: z
    .array(z.object({ emojiId: z.string().min(1), name: z.string() }))
    .max(EMOJI_IMPORT_MAX_ITEMS + CUSTOM_EMOJI_MAX_PER_WORKSPACE)
    .refine((items) => new Set(items.map((item) => item.emojiId)).size === items.length, {
      message: "Each item can be confirmed once",
    }),
  /** Emoji the import listed as gone from the pack. */
  remove: z.array(z.string().min(1)).max(CUSTOM_EMOJI_MAX_PER_WORKSPACE).default([]),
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
      const { items, remove } = validateRequest(confirmSchema, req.body)
      res.json(
        await emojiImportService.confirm({
          workspaceId: req.workspaceId!,
          userId: req.user!.id,
          role: req.user!.role,
          isAdmin: sessionHasPermission(req, WORKSPACE_PERMISSION_SCOPES.WORKSPACE_ADMIN),
          importId,
          items,
          remove,
        })
      )
    },
  }
}
