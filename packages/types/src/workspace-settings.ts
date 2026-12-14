import { type WorkSchedule, DEFAULT_WORK_SCHEDULE } from "./work-schedule"
import { type StatusPreset, SYSTEM_DEFAULT_STATUSES } from "./user-status"

export const DEFAULT_MAX_PENDING_FOLLOW_UPS = 10
export const MAX_PENDING_FOLLOW_UPS_MIN = 1
export const MAX_PENDING_FOLLOW_UPS_MAX = 100

export const DEFAULT_SUBAGENT_MODELS: string[] = [
  "openrouter:openai/gpt-6.1-terra",
  "openrouter:anthropic/claude-sonnet-5.5",
]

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
