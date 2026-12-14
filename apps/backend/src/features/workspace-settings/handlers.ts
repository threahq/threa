import { z } from "zod"
import type { Request, Response } from "express"
import {
  GUEST_DM_POLICIES,
  VOICE_STEERING_WORDS_MAX,
  VOICE_STEERING_WORD_MAX_LENGTH,
  MAX_PENDING_FOLLOW_UPS_MIN,
  MAX_PENDING_FOLLOW_UPS_MAX,
  type GuestDmPolicy,
} from "@threahq/types"
import type { WorkspaceSettingsService } from "./service"
import { workScheduleSchema, statusPresetsSchema } from "../../lib/schemas"
import { isValidIanaTimezone, validateRequest } from "@threahq/backend-common"

const updateWorkspaceSettingsSchema = z
  .object({
    defaultWorkSchedule: workScheduleSchema.optional(),
    userStatusPresets: statusPresetsSchema.optional(),
    memoLanguage: z.string().trim().min(1).max(40).nullable().optional(),
    voiceSteeringWords: z
      .array(z.string().trim().min(1).max(VOICE_STEERING_WORD_MAX_LENGTH))
      .max(VOICE_STEERING_WORDS_MAX)
      .optional(),
    maxPendingFollowUps: z.number().int().min(MAX_PENDING_FOLLOW_UPS_MIN).max(MAX_PENDING_FOLLOW_UPS_MAX).optional(),
    defaultCompanionPersonaId: z.string().min(1).max(64).nullable().optional(),
    billingTimezone: z
      .string()
      .refine(isValidIanaTimezone, { message: "must be a valid IANA timezone identifier" })
      .optional(),
    subagentModels: z.array(z.string().trim().min(1).max(128)).max(20).optional(),
    sandboxInternet: z.boolean().optional(),
    guestDmPolicy: z.enum(Object.values(GUEST_DM_POLICIES) as [GuestDmPolicy, ...GuestDmPolicy[]]).optional(),
    premiumModels: z.boolean().optional(),
  })
  .strict()

export { updateWorkspaceSettingsSchema }

interface Dependencies {
  workspaceSettingsService: WorkspaceSettingsService
}

export function createWorkspaceSettingsHandlers({ workspaceSettingsService }: Dependencies) {
  return {
    async get(req: Request, res: Response) {
      const workspaceId = req.workspaceId!
      const settings = await workspaceSettingsService.getSettings(workspaceId)
      res.json({ settings })
    },

    async update(req: Request, res: Response) {
      const workspaceId = req.workspaceId!

      const data = validateRequest(updateWorkspaceSettingsSchema, req.body)

      const settings = await workspaceSettingsService.updateSettings(workspaceId, data)
      res.json({ settings })
    },
  }
}
