import type { Pool } from "pg"
import { PlatformAdminAccessRepository } from "./repository"

export interface ApplyPlatformAdminSyncInput {
  workspaceId: string
  workosUserId: string
  isPlatformAdmin: boolean
}

export class PlatformAdminService {
  constructor(private pool: Pool) {}

  async hasAccess(workspaceId: string, workosUserId: string): Promise<boolean> {
    return PlatformAdminAccessRepository.hasAccess(this.pool, workspaceId, workosUserId)
  }

  async applySync(input: ApplyPlatformAdminSyncInput): Promise<void> {
    await PlatformAdminAccessRepository.setAccess(
      this.pool,
      input.workspaceId,
      input.workosUserId,
      input.isPlatformAdmin
    )
  }
}
