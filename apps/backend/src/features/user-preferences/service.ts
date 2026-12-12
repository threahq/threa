import { Pool } from "pg"
import { withTransaction, type Querier } from "../../db"
import { UserPreferencesRepository } from "./repository"
import { OutboxRepository } from "../../lib/outbox"
import { assertAssignablePersona } from "../agents"
import { assertUsableAgentBot } from "../bot-runtimes"
import { toShortcode } from "../emoji"
import { UserDeviceContextRepository } from "../device-context"
import { ReadStateRepository, releaseInboxHold } from "../streams"
import { HttpError } from "../../lib/errors"
import {
  type UserPreferences,
  type UpdateUserPreferencesInput,
  type AccessibilityPreferences,
  DEFAULT_USER_PREFERENCES,
  DEFAULT_ACCESSIBILITY,
  ANALYTICS_CONSENT_KEY,
  ANALYTICS_CONSENT_GRANTED,
  ScratchpadAgentErrorCodes,
} from "@threahq/types"

function mergeOverrides(
  workspaceId: string,
  userId: string,
  overrides: Array<{ key: string; value: unknown }>
): UserPreferences {
  const result: UserPreferences = {
    workspaceId,
    userId,
    ...structuredClone(DEFAULT_USER_PREFERENCES),
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  }

  for (const { key, value } of overrides) {
    if (key.startsWith("accessibility.")) {
      const accessibilityKey = key.slice("accessibility.".length) as keyof AccessibilityPreferences
      ;(result.accessibility as unknown as Record<string, unknown>)[accessibilityKey] = value
    } else if (key.startsWith("keyboardShortcuts.")) {
      const shortcutKey = key.slice("keyboardShortcuts.".length)
      result.keyboardShortcuts[shortcutKey] = value as string
    } else {
      ;(result as unknown as Record<string, unknown>)[key] = value
    }
  }

  return result
}

function getDefaultValue(key: string): unknown {
  if (key.startsWith("accessibility.")) {
    const accessibilityKey = key.slice("accessibility.".length) as keyof AccessibilityPreferences
    return DEFAULT_ACCESSIBILITY[accessibilityKey]
  }
  if (key.startsWith("keyboardShortcuts.")) {
    return undefined
  }
  return (DEFAULT_USER_PREFERENCES as Record<string, unknown>)[key]
}

function matchesDefault(key: string, value: unknown): boolean {
  const defaultValue = getDefaultValue(key)
  return JSON.stringify(value) === JSON.stringify(defaultValue)
}

function flattenUpdates(updates: UpdateUserPreferencesInput): Array<{ key: string; value: unknown }> {
  const pairs: Array<{ key: string; value: unknown }> = []

  const simpleKeys = [
    "theme",
    "messageDisplay",
    "dateFormat",
    "timeFormat",
    "timezone",
    "language",
    "notificationLevel",
    "sidebarCollapsed",
    "messageSendMode",
    "mobileInlineAttachments",
    "convertEmoticons",
    "linkPreviewDefault",
    "linkPreviewOpenCount",
    "linkPreviewTypeOverrides",
    "labelRemoveOnMove",
    "unreadOpenPosition",
    "inboxClearMode",
    "pushActions",
    "pushReminderMinutes",
    "pushQuickReaction",
    "quietOutsideWorkingHours",
    "scratchpadCustomPrompt",
    "codeBlockCollapseEnabled",
    "codeBlockCollapseThreshold",
    "blockquoteCollapseEnabled",
    "blockquoteCollapseThreshold",
    "jumboEmojiEnabled",
    "jumboEmojiMax",
    "codeBlockWrap",
    "codeBlockWrapOverrides",
    "messageCollapseEnabled",
    "messageCollapseAtHeight",
    "messageCollapseToHeight",
    "messageCollapseThreshold",
    "boardCardCollapseEnabled",
    "boardCardCollapseAtHeight",
    "boardCardCollapseToHeight",
    "boardCardCollapseThreshold",
    "boardFullTailCount",
    "boardLedgerRows",
    "boardLeadLineLength",
    "boardMassBadge",
    "boardDefaultLens",
    "boardDefaultViewId",
    "voiceTranscriptionModel",
    "voicePolishLevel",
    "voiceSteeringWords",
    "workSchedule",
    "defaultCompanionPersonaId",
    "defaultAgentBotId",
    "defaultAgentModel",
    "lastAgentBotId",
    "subagentModels",
    "statusPresets",
    "gettingStartedDismissed",
    "performanceDiagnosticsOptIn",
    "analyticsConsent",
    "sessionReplayOptIn",
    "shareDeviceWithAgents",
  ] as const

  const withdrawsConsent = updates.analyticsConsent !== undefined && updates.analyticsConsent !== "granted"

  for (const key of simpleKeys) {
    if (updates[key] === undefined) continue
    if (key === "sessionReplayOptIn" && withdrawsConsent) continue
    pairs.push({ key, value: updates[key] })
  }

  if (withdrawsConsent) {
    pairs.push({ key: "sessionReplayOptIn", value: false })
  }

  if (updates.accessibility) {
    for (const [subKey, value] of Object.entries(updates.accessibility)) {
      if (value !== undefined) {
        pairs.push({ key: `accessibility.${subKey}`, value })
      }
    }
  }

  if (updates.keyboardShortcuts) {
    for (const [actionId, binding] of Object.entries(updates.keyboardShortcuts)) {
      pairs.push({ key: `keyboardShortcuts.${actionId}`, value: binding })
    }
  }

  return pairs
}

export class UserPreferencesService {
  constructor(private pool: Pool) {}

  async findAnalyticsConsentGrant(db: Querier, workspaceId: string, userId: string): Promise<string | null> {
    return UserPreferencesRepository.findOverrideGeneration(
      db,
      workspaceId,
      userId,
      ANALYTICS_CONSENT_KEY,
      ANALYTICS_CONSENT_GRANTED
    )
  }

  async getPreferences(workspaceId: string, userId: string): Promise<UserPreferences> {
    const overrides = await UserPreferencesRepository.findOverrides(this.pool, workspaceId, userId)
    return mergeOverrides(workspaceId, userId, overrides)
  }

  private async withDefaultAgentModel(
    workspaceId: string,
    userId: string,
    updates: UpdateUserPreferencesInput
  ): Promise<UpdateUserPreferencesInput> {
    const { defaultAgentBotId, defaultAgentModel } = updates
    if (defaultAgentBotId) return { ...updates, defaultAgentModel: defaultAgentModel ?? null }
    if (!defaultAgentModel) return defaultAgentBotId === null ? { ...updates, defaultAgentModel: null } : updates
    if (defaultAgentBotId === undefined && (await this.getPreferences(workspaceId, userId)).defaultAgentBotId) {
      return updates
    }
    throw new HttpError("A default model needs a default bot", {
      status: 400,
      code: ScratchpadAgentErrorCodes.MODEL_WITHOUT_BOT,
    })
  }

  async updatePreferences(
    workspaceId: string,
    userId: string,
    requested: UpdateUserPreferencesInput
  ): Promise<UserPreferences> {
    const updates = await this.withDefaultAgentModel(workspaceId, userId, requested)
    await assertAssignablePersona(this.pool, updates.defaultCompanionPersonaId, workspaceId, { callerUserId: userId })
    for (const botId of [updates.defaultAgentBotId, updates.lastAgentBotId]) {
      if (botId) await assertUsableAgentBot(this.pool, { workspaceId, userId, botId })
    }
    if (updates.pushQuickReaction !== undefined && toShortcode(updates.pushQuickReaction) === null) {
      throw new HttpError("Invalid emoji", { status: 400, code: "INVALID_EMOJI" })
    }
    return withTransaction(this.pool, async (client) => {
      const currentOverrides =
        updates.keyboardShortcuts !== undefined
          ? await UserPreferencesRepository.findOverrides(client, workspaceId, userId)
          : null
      const pairs = flattenUpdates(updates)

      const toSet: Array<{ key: string; value: unknown }> = []
      const toDelete: string[] = []

      for (const { key, value } of pairs) {
        if (matchesDefault(key, value)) {
          toDelete.push(key)
        } else {
          toSet.push({ key, value })
        }
      }

      if (currentOverrides) {
        const nextShortcutKeys = new Set(
          Object.keys(updates.keyboardShortcuts ?? {}).map((actionId) => `keyboardShortcuts.${actionId}`)
        )

        for (const { key } of currentOverrides) {
          if (!key.startsWith("keyboardShortcuts.")) continue
          if (nextShortcutKeys.has(key)) continue
          toDelete.push(key)
        }
      }

      const sharingOff = updates.shareDeviceWithAgents === false
      if (sharingOff) await UserDeviceContextRepository.lockUser(client, workspaceId, userId)

      if (toSet.length > 0) {
        await UserPreferencesRepository.bulkSetOverrides(client, workspaceId, userId, toSet)
      }
      if (toDelete.length > 0) {
        await UserPreferencesRepository.bulkDeleteOverrides(client, workspaceId, userId, toDelete)
      }

      if (sharingOff) await UserDeviceContextRepository.delete(client, workspaceId, userId)

      if (updates.inboxClearMode === "read") {
        const held = await ReadStateRepository.listInboxHeldStreamIds(client, workspaceId, userId)
        await releaseInboxHold(client, workspaceId, userId, held)
      }

      const overrides = await UserPreferencesRepository.findOverrides(client, workspaceId, userId)
      const preferences = mergeOverrides(workspaceId, userId, overrides)

      await OutboxRepository.insert(client, "user_preferences:updated", {
        workspaceId,
        authorId: userId,
        preferences,
      })

      return preferences
    })
  }
}
