import { Pool } from "pg"
import { withTransaction } from "../../db"
import { WorkspaceSettingsRepository } from "./repository"
import { OutboxRepository } from "../../lib/outbox"
import { assertAssignablePersona } from "../agents"
import { type WorkspaceSettings, type UpdateWorkspaceSettingsInput, DEFAULT_WORKSPACE_SETTINGS } from "@threahq/types"
import type { ModelRegistry } from "@threahq/agent-runtime"
import { HttpError } from "../../lib/errors"

function mergeOverrides(workspaceId: string, overrides: Array<{ key: string; value: unknown }>): WorkspaceSettings {
  const result: WorkspaceSettings = {
    workspaceId,
    ...structuredClone(DEFAULT_WORKSPACE_SETTINGS),
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  }
  for (const { key, value } of overrides) {
    ;(result as unknown as Record<string, unknown>)[key] = value
  }
  return result
}

function getDefaultValue(key: string): unknown {
  return (DEFAULT_WORKSPACE_SETTINGS as Record<string, unknown>)[key]
}

function matchesDefault(key: string, value: unknown): boolean {
  return JSON.stringify(value) === JSON.stringify(getDefaultValue(key))
}

function flattenUpdates(updates: UpdateWorkspaceSettingsInput): Array<{ key: string; value: unknown }> {
  const pairs: Array<{ key: string; value: unknown }> = []
  const simpleKeys = [
    "defaultWorkSchedule",
    "userStatusPresets",
    "memoLanguage",
    "voiceSteeringWords",
    "maxPendingFollowUps",
    "defaultCompanionPersonaId",
    "billingTimezone",
    "subagentModels",
    "sandboxInternet",
    "guestDmPolicy",
    "premiumModels",
  ] as const
  for (const key of simpleKeys) {
    if (updates[key] !== undefined) {
      pairs.push({ key, value: updates[key] })
    }
  }
  return pairs
}

export class WorkspaceSettingsService {
  constructor(
    private pool: Pool,
    private modelRegistry: ModelRegistry
  ) {}

  async getSettings(workspaceId: string): Promise<WorkspaceSettings> {
    const overrides = await WorkspaceSettingsRepository.findOverrides(this.pool, workspaceId)
    return mergeOverrides(workspaceId, overrides)
  }

  async updateSettings(workspaceId: string, requested: UpdateWorkspaceSettingsInput): Promise<WorkspaceSettings> {
    await assertAssignablePersona(this.pool, requested.defaultCompanionPersonaId, workspaceId)
    const updates = { ...requested, subagentModels: this.delegableModelIds(requested.subagentModels) }
    return withTransaction(this.pool, async (client) => {
      for (const { key, value } of flattenUpdates(updates)) {
        if (matchesDefault(key, value)) {
          await WorkspaceSettingsRepository.deleteOverride(client, workspaceId, key)
        } else {
          await WorkspaceSettingsRepository.setOverride(client, workspaceId, key, value)
        }
      }

      const overrides = await WorkspaceSettingsRepository.findOverrides(client, workspaceId)
      const settings = mergeOverrides(workspaceId, overrides)

      await OutboxRepository.insert(client, "workspace_settings:updated", { workspaceId, settings })

      return settings
    })
  }

  private delegableModelIds(models: string[] | undefined): string[] | undefined {
    if (!models) return undefined
    const unknown = models.filter((model) => !this.modelRegistry.isChatModel(model))
    if (unknown.length > 0) {
      throw new HttpError(`Unknown or non-chat model: ${unknown.join(", ")}`, {
        status: 400,
        code: "UNKNOWN_SUBAGENT_MODEL",
      })
    }
    return [...new Set(models.map((model) => this.modelRegistry.modelIdOf(model) ?? model))]
  }
}
