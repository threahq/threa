import { DEFAULT_WORKSPACE_SETTINGS, type WorkspaceSettings } from "@threahq/types"
import type { Querier } from "../../db"
import { WorkspaceSettingsRepository } from "../workspace-settings"
import { isValidIanaTimezone, monthRangeInTimezone } from "@threahq/backend-common"

const BILLING_TIMEZONE_KEY = "billingTimezone" satisfies keyof WorkspaceSettings

export async function resolveBillingTimezone(db: Querier, workspaceId: string): Promise<string> {
  const override = await WorkspaceSettingsRepository.findOverride(db, workspaceId, BILLING_TIMEZONE_KEY)
  const stored = typeof override?.value === "string" ? override.value : null
  if (stored && isValidIanaTimezone(stored)) return stored
  return DEFAULT_WORKSPACE_SETTINGS.billingTimezone
}

export async function resolveBudgetMonthRange(db: Querier, workspaceId: string): Promise<{ start: Date; end: Date }> {
  return monthRangeInTimezone(await resolveBillingTimezone(db, workspaceId))
}
