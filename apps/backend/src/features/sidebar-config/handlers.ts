import { z } from "zod"
import type { Request, Response } from "express"
import type { SidebarConfigService } from "./service"
import { HttpError } from "../../lib/errors"
import {
  SIDEBAR_SECTION_KEYS,
  SIDEBAR_TYPE_SECTIONS,
  SIDEBAR_BASE_PRESETS,
  SIDEBAR_SECTION_FILTERS,
  SIDEBAR_SECTION_ORDERS,
  SIDEBAR_QUICK_LINK_VISIBILITIES,
  MAX_CUSTOM_SECTION_NAME_LENGTH,
  MAX_CUSTOM_SECTION_STREAM_IDS,
} from "@threahq/types"

const sidebarSectionSpecSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("smart"), bucket: z.enum(SIDEBAR_SECTION_KEYS) }),
  z.object({ kind: z.literal("type"), streamType: z.enum(SIDEBAR_TYPE_SECTIONS) }),
  z.object({ kind: z.literal("label"), labelId: z.string().min(1).max(64) }),
  z.object({
    kind: z.literal("custom"),
    sectionId: z.string().min(1).max(64),
    name: z.string().trim().min(1).max(MAX_CUSTOM_SECTION_NAME_LENGTH),
    streamIds: z.array(z.string().min(1).max(64)).max(MAX_CUSTOM_SECTION_STREAM_IDS).optional().default([]),
  }),
  z.object({ kind: z.literal("unread") }),
  z.object({ kind: z.literal("quicklinks") }),
])

const sidebarSectionSchema = z.object({
  id: z.string().min(1).max(64),
  spec: sidebarSectionSpecSchema,
  filter: z.enum(SIDEBAR_SECTION_FILTERS).optional(),
  order: z.enum(SIDEBAR_SECTION_ORDERS).optional(),
  reverse: z.boolean().optional(),
})

const sidebarQuickLinkSchema = z.object({
  key: z.string().min(1).max(64),
  visibility: z.enum(SIDEBAR_QUICK_LINK_VISIBILITIES).optional(),
  enabled: z.boolean().optional(),
})

const updateSidebarConfigSchema = z.object({
  version: z.number().int().optional(),
  basePreset: z.enum(SIDEBAR_BASE_PRESETS),
  sections: z.array(sidebarSectionSchema).max(50),
  quickLinks: z.array(sidebarQuickLinkSchema).max(32).optional().default([]),
})

export { updateSidebarConfigSchema }

interface Dependencies {
  sidebarConfigService: SidebarConfigService
}

export function createSidebarConfigHandlers({ sidebarConfigService }: Dependencies) {
  return {
    async get(req: Request, res: Response) {
      const userId = req.user!.id
      const workspaceId = req.workspaceId!

      const sidebarConfig = await sidebarConfigService.getConfig(workspaceId, userId)
      res.json({ sidebarConfig })
    },

    async update(req: Request, res: Response) {
      const userId = req.user!.id
      const workspaceId = req.workspaceId!

      const result = updateSidebarConfigSchema.safeParse(req.body)
      if (!result.success) {
        throw new HttpError("Invalid sidebar config", { status: 400, code: "VALIDATION_ERROR" })
      }

      const sidebarConfig = await sidebarConfigService.updateConfig(workspaceId, userId, result.data)
      res.json({ sidebarConfig })
    },
  }
}
