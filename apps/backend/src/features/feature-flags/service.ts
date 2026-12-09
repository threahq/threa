import type { Pool } from "pg"
import {
  resolveFeatureFlags,
  type FeatureFlagKey,
  type FeatureFlagLayers,
  type FeatureFlagScope,
  type FeatureFlagValue,
  type FeatureFlags,
} from "@threahq/types"
import { withTransaction } from "../../db"
import { logger } from "../../lib/logger"
import { OutboxRepository } from "../../lib/outbox"
import { UserRepository } from "../workspaces"
import { FeatureFlagOverrideRepository } from "./repository"

export interface ApplyFeatureFlagSyncInput {
  workspaceId: string
  subjectType: FeatureFlagScope
  subjectId: string
  overrides: Record<string, string>
}

export class FeatureFlagService {
  constructor(private pool: Pool) {}

  async getFlagLayers(workspaceId: string, workosUserId: string): Promise<FeatureFlagLayers> {
    return FeatureFlagOverrideRepository.findLayers(this.pool, workspaceId, workosUserId)
  }

  async getFlags(workspaceId: string, workosUserId: string): Promise<FeatureFlags> {
    return resolveFeatureFlags(await this.getFlagLayers(workspaceId, workosUserId))
  }

  async getFlag<K extends FeatureFlagKey>(
    workspaceId: string,
    workosUserId: string,
    key: K
  ): Promise<FeatureFlagValue<K>> {
    const flags = await this.getFlags(workspaceId, workosUserId)
    return flags[key]
  }

  async getWorkspaceFlag<K extends FeatureFlagKey>(workspaceId: string, key: K): Promise<FeatureFlagValue<K>> {
    const workspace = await FeatureFlagOverrideRepository.findWorkspaceOverrides(this.pool, workspaceId)
    return resolveFeatureFlags({ workspace, user: {} })[key]
  }

  async applySync(input: ApplyFeatureFlagSyncInput): Promise<void> {
    const { workspaceId, subjectType, subjectId, overrides } = input

    if (subjectType === "workspace") {
      await withTransaction(this.pool, async (client) => {
        await FeatureFlagOverrideRepository.replaceForSubject(client, workspaceId, "workspace", subjectId, overrides)
        await OutboxRepository.insert(client, "feature_flags:workspace_updated", { workspaceId, overrides })
      })
      return
    }

    const user = await UserRepository.findByWorkosUserIdInWorkspace(this.pool, workspaceId, subjectId)
    await withTransaction(this.pool, async (client) => {
      await FeatureFlagOverrideRepository.replaceForSubject(client, workspaceId, "user", subjectId, overrides)
      if (user) {
        await OutboxRepository.insert(client, "feature_flags:updated", {
          workspaceId,
          targetUserId: user.id,
          overrides,
        })
      } else {
        logger.info(
          { workspaceId, workosUserId: subjectId },
          "Feature flag sync stored without broadcast: no regional user for WorkOS id yet"
        )
      }
    })
  }
}
