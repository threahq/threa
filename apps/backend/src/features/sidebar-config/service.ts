import { Pool } from "pg"
import { withTransaction } from "../../db"
import { SidebarConfigRepository } from "./repository"
import { OutboxRepository } from "../../lib/outbox"
import {
  type SidebarConfig,
  type RawSidebarConfig,
  DEFAULT_SIDEBAR_CONFIG,
  normalizeSidebarConfig,
} from "@threahq/types"

export class SidebarConfigService {
  constructor(private pool: Pool) {}

  async getConfig(workspaceId: string, userId: string): Promise<SidebarConfig> {
    const stored = await SidebarConfigRepository.find(this.pool, workspaceId, userId)
    return normalizeSidebarConfig(stored ?? DEFAULT_SIDEBAR_CONFIG)
  }

  async updateConfig(workspaceId: string, userId: string, config: RawSidebarConfig): Promise<SidebarConfig> {
    const normalized = normalizeSidebarConfig(config)
    return withTransaction(this.pool, async (client) => {
      await SidebarConfigRepository.upsert(client, workspaceId, userId, normalized)

      await OutboxRepository.insert(client, "sidebar_config:updated", {
        workspaceId,
        authorId: userId,
        sidebarConfig: normalized,
      })

      return normalized
    })
  }
}
