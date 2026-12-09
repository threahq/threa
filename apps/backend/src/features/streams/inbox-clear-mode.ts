import type { Querier } from "../../db"
import { UserPreferencesRepository } from "../user-preferences"
import { DEFAULT_USER_PREFERENCES, type InboxClearMode } from "@threahq/types"

const INBOX_CLEAR_MODE_KEY = "inboxClearMode" satisfies keyof typeof DEFAULT_USER_PREFERENCES

export async function resolveInboxClearMode(db: Querier, workspaceId: string, userId: string): Promise<InboxClearMode> {
  const override = await UserPreferencesRepository.findOverride(db, workspaceId, userId, INBOX_CLEAR_MODE_KEY)
  return (override?.value as InboxClearMode | undefined) ?? DEFAULT_USER_PREFERENCES.inboxClearMode
}
