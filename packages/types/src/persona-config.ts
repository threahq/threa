import { z } from "zod"
import { AGENT_TOOL_NAMES, TONE_PRESETS, BREVITY_PRESETS, PERSONA_MANAGED_BY, type PersonaStatus } from "./constants"

export interface PersonaModelOption {
  id: string
  label: string
  singleRegion: boolean
}

export const PERSONA_SYSTEM_PROMPT_MAX_CHARS = 8000

export const PERSONA_SLOT_MAX_CHARS = 500

export const PERSONA_NAME_MAX_CHARS = 100
export const PERSONA_DESCRIPTION_MAX_CHARS = 500

export const SYSTEM_PERSONA_EDITABLE_FIELDS = [
  "enabledTools",
  "model",
  "escalationModel",
  "tonePreset",
  "brevityPreset",
] as const
export type SystemPersonaEditableField = (typeof SYSTEM_PERSONA_EDITABLE_FIELDS)[number]

const personaConfigBaseSchema = z.object({
  name: z.string().min(1).max(PERSONA_NAME_MAX_CHARS),
  description: z.string().max(PERSONA_DESCRIPTION_MAX_CHARS).nullable(),
  avatarEmoji: z.string().nullable(),
  systemPrompt: z.string().min(1).max(PERSONA_SYSTEM_PROMPT_MAX_CHARS),
  model: z.string().min(1),
  escalationModel: z.string().min(1).nullable(),
  temperature: z.number().min(0).max(2).nullable(),
  maxTokens: z.number().int().positive().nullable(),
  enabledTools: z.array(z.enum(AGENT_TOOL_NAMES)),
  tonePrompt: z.string().max(PERSONA_SLOT_MAX_CHARS).nullable(),
  brevityPrompt: z.string().max(PERSONA_SLOT_MAX_CHARS).nullable(),
})

export const personaConfigPatchSchema = personaConfigBaseSchema
  .extend({
    tonePreset: z.enum(TONE_PRESETS).nullable(),
    brevityPreset: z.enum(BREVITY_PRESETS).nullable(),
  })
  .partial()
  .strict()

export type PersonaConfigPatch = z.infer<typeof personaConfigPatchSchema>

export const personaCustomConfigSchema = personaConfigBaseSchema.strict()

export type PersonaCustomConfig = z.infer<typeof personaCustomConfigSchema>

export const personaConfigStatusSchema = z.enum(["active", "disabled", "archived"])
export type PersonaConfigStatus = z.infer<typeof personaConfigStatusSchema>

const personaConfigVisibilitySchema = z.enum(["visible", "internal"])

export const personaResolvedConfigSchema = z.object({
  id: z.string(),
  workspaceId: z.string().nullable(),
  slug: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  avatarEmoji: z.string().nullable(),
  avatarUrl: z.string().nullable(),
  systemPrompt: z.string().min(1),
  model: z.string().min(1),
  escalationModel: z.string().min(1).nullable(),
  temperature: z.number().nullable(),
  maxTokens: z.number().int().positive().nullable(),
  enabledTools: z.array(z.enum(AGENT_TOOL_NAMES)),
  tonePreset: z.enum(TONE_PRESETS).nullable(),
  brevityPreset: z.enum(BREVITY_PRESETS).nullable(),
  tonePrompt: z.string().max(PERSONA_SLOT_MAX_CHARS).nullable(),
  brevityPrompt: z.string().max(PERSONA_SLOT_MAX_CHARS).nullable(),
  managedBy: z.enum(PERSONA_MANAGED_BY),
  status: personaConfigStatusSchema,
  visibility: personaConfigVisibilitySchema,
  e2eCapable: z.boolean(),
})

export type PersonaResolvedConfig = z.infer<typeof personaResolvedConfigSchema>

export type PersonaKind = "builtin" | "custom" | "personal"

export interface PersonaListItem {
  id: string
  slug: string
  name: string
  description: string | null
  avatarEmoji: string | null
  model: string
  kind: PersonaKind
  ownerUserId: string | null
  avatarUrl: string | null
  isCustomized: boolean
  status: PersonaStatus
}

export interface PersonaDraftState {
  patch: PersonaConfigPatch
  testStreamId: string | null
  updatedAt: string
}

export const PERSONA_ATTACHMENT_MAX_COUNT = 50

export const PERSONA_ATTACHMENT_MAX_SIZE_BYTES = 20 * 1024 * 1024

export const PERSONA_ATTACHMENT_ALLOWED_MIME_TYPES = [
  "application/pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/json",
] as const

export const PERSONA_ATTACHMENT_ALLOWED_MIME_PREFIXES = ["text/"] as const

export function isPersonaAttachmentMimeAllowed(mimeType: string): boolean {
  const normalized = mimeType.split(";")[0]!.trim().toLowerCase()
  return (
    PERSONA_ATTACHMENT_ALLOWED_MIME_PREFIXES.some((prefix) => normalized.startsWith(prefix)) ||
    (PERSONA_ATTACHMENT_ALLOWED_MIME_TYPES as readonly string[]).includes(normalized)
  )
}

export const PERSONA_ATTACHMENT_PROCESSING_STATUSES = ["processing", "ready", "failed"] as const
export type PersonaAttachmentProcessingStatus = (typeof PERSONA_ATTACHMENT_PROCESSING_STATUSES)[number]

export const PERSONA_ATTACHMENT_CONTEXT_MODES = ["full", "summary", "name_only"] as const
export type PersonaAttachmentContextMode = (typeof PERSONA_ATTACHMENT_CONTEXT_MODES)[number]

export interface PersonaAttachmentItem {
  id: string
  filename: string
  mimeType: string
  sizeBytes: number
  processingStatus: PersonaAttachmentProcessingStatus
  contextMode: PersonaAttachmentContextMode | null
  position: number
  createdAt: string
}

export interface PersonaConfigResponse {
  kind: PersonaKind
  defaults: PersonaResolvedConfig | null
  overridePatch: PersonaConfigPatch | null
  overrideUpdatedAt: string | null
  resolved: PersonaResolvedConfig
  draft: PersonaDraftState | null
  availableModels: PersonaModelOption[]
  attachments: PersonaAttachmentItem[]
}

export const PERSONA_REVISION_AUTHOR_KINDS = ["user", "persona"] as const
export type PersonaRevisionAuthorKind = (typeof PERSONA_REVISION_AUTHOR_KINDS)[number]

export interface PersonaConfigRevision {
  id: string
  version: number
  patch: PersonaConfigPatch
  createdByKind: PersonaRevisionAuthorKind
  createdById: string
  createdAt: string
}

export interface RestorePersonaRevisionInput {
  expectedUpdatedAt: string | null
}

export interface UpdatePersonaOverrideInput {
  patch: PersonaConfigPatch
  expectedUpdatedAt: string | null
}

export interface ForkPersonaInput {
  sourcePersonaId: string | null
  name: string
  scope?: "workspace" | "personal"
}

export interface UpdatePersonaCustomInput {
  config: PersonaCustomConfig
  expectedUpdatedAt: string | null
}
