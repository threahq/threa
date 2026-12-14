import { type WorkSchedule, DEFAULT_WORK_SCHEDULE } from "./work-schedule"
import { type StatusPreset, SYSTEM_DEFAULT_STATUSES } from "./user-status"

export const DEFAULT_MAX_PENDING_FOLLOW_UPS = 10
export const MAX_PENDING_FOLLOW_UPS_MIN = 1
export const MAX_PENDING_FOLLOW_UPS_MAX = 100

export const SUBAGENT_MODEL_TIERS = ["standard", "premium"] as const
export type SubagentModelTier = (typeof SUBAGENT_MODEL_TIERS)[number]

export interface SubagentModelCatalogEntry {
  id: string
  label: string
  tier: SubagentModelTier
  inputPricePerMTok: number
  outputPricePerMTok: number
  defaultEnabled: boolean
  singleRegion?: true
}

export const SUBAGENT_MODEL_CATALOG: readonly SubagentModelCatalogEntry[] = [
  {
    id: "openrouter:openai/gpt-5.6-terra",
    label: "GPT-5.6 Terra",
    tier: "standard",
    inputPricePerMTok: 2,
    outputPricePerMTok: 12,
    defaultEnabled: true,
  },
  {
    id: "openrouter:anthropic/claude-sonnet-5",
    label: "Claude Sonnet 5",
    tier: "standard",
    inputPricePerMTok: 2,
    outputPricePerMTok: 10,
    defaultEnabled: true,
  },
  {
    id: "openrouter:google/gemini-3.6-flash",
    label: "Gemini 3.6 Flash",
    tier: "standard",
    inputPricePerMTok: 0.75,
    outputPricePerMTok: 3.75,
    defaultEnabled: false,
  },
  {
    id: "openrouter:openai/gpt-6-luna",
    label: "GPT-6 Luna",
    tier: "standard",
    inputPricePerMTok: 0.1,
    outputPricePerMTok: 0.5,
    defaultEnabled: false,
  },
  {
    id: "openrouter:anthropic/claude-haiku-5.5",
    label: "Claude Haiku 5.5",
    tier: "standard",
    inputPricePerMTok: 0.1,
    outputPricePerMTok: 0.5,
    defaultEnabled: false,
  },
  {
    id: "openrouter:openai/gpt-5.6-luna",
    label: "GPT-5.6 Luna",
    tier: "standard",
    inputPricePerMTok: 0.2,
    outputPricePerMTok: 1.2,
    defaultEnabled: false,
  },
  {
    id: "subq:subq-savant-1.4",
    label: "SubQ Savant 1.4",
    tier: "standard",
    inputPricePerMTok: 0.1,
    outputPricePerMTok: 0.5,
    defaultEnabled: false,
    singleRegion: true,
  },
  {
    id: "openrouter:anthropic/claude-opus-5",
    label: "Claude Opus 5",
    tier: "premium",
    inputPricePerMTok: 5,
    outputPricePerMTok: 25,
    defaultEnabled: false,
  },
  {
    id: "openrouter:openai/gpt-5.6-sol",
    label: "GPT-5.6 Sol",
    tier: "premium",
    inputPricePerMTok: 5,
    outputPricePerMTok: 30,
    defaultEnabled: false,
  },
] as const

export const DEFAULT_SUBAGENT_MODELS: string[] = SUBAGENT_MODEL_CATALOG.filter((entry) => entry.defaultEnabled).map(
  (entry) => entry.id
)

export const GUEST_DM_POLICIES = { OFF: "off", ADMINS: "admins", OPEN: "open" } as const
export type GuestDmPolicy = (typeof GUEST_DM_POLICIES)[keyof typeof GUEST_DM_POLICIES]

export interface DmParty {
  guest: boolean
  admin: boolean
}

export function isGuestDmOpen(policy: GuestDmPolicy, parties: readonly DmParty[]): boolean {
  if (!parties.some((party) => party.guest) || policy === GUEST_DM_POLICIES.OPEN) return true
  if (policy === GUEST_DM_POLICIES.OFF) return false
  return parties.every((party, index) => !party.guest || parties.every((other, i) => i === index || other.admin))
}

export interface WorkspaceSettings {
  workspaceId: string
  defaultWorkSchedule: WorkSchedule
  userStatusPresets: StatusPreset[]
  memoLanguage: string | null
  voiceSteeringWords: string[]
  maxPendingFollowUps: number
  defaultCompanionPersonaId: string | null
  billingTimezone: string
  subagentModels: string[]
  sandboxInternet: boolean
  guestDmPolicy: GuestDmPolicy
  premiumModels: boolean
  createdAt: string
  updatedAt: string
}

export const DEFAULT_WORKSPACE_SETTINGS: Omit<WorkspaceSettings, "workspaceId" | "createdAt" | "updatedAt"> = {
  defaultWorkSchedule: DEFAULT_WORK_SCHEDULE,
  userStatusPresets: SYSTEM_DEFAULT_STATUSES,
  memoLanguage: null,
  voiceSteeringWords: [],
  maxPendingFollowUps: DEFAULT_MAX_PENDING_FOLLOW_UPS,
  defaultCompanionPersonaId: null,
  billingTimezone: "UTC",
  subagentModels: DEFAULT_SUBAGENT_MODELS,
  sandboxInternet: true,
  guestDmPolicy: GUEST_DM_POLICIES.OFF,
  premiumModels: false,
}

export interface UpdateWorkspaceSettingsInput {
  defaultWorkSchedule?: WorkSchedule
  userStatusPresets?: StatusPreset[]
  memoLanguage?: string | null
  voiceSteeringWords?: string[]
  maxPendingFollowUps?: number
  defaultCompanionPersonaId?: string | null
  billingTimezone?: string
  subagentModels?: string[]
  sandboxInternet?: boolean
  guestDmPolicy?: GuestDmPolicy
  premiumModels?: boolean
}

export type WorkspaceSettingKey = keyof Omit<WorkspaceSettings, "workspaceId" | "createdAt" | "updatedAt">
