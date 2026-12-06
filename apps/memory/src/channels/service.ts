import type { Pool } from "pg"
import type { MemoryHost } from "@threahq/memory"
import type { MemoryMode } from "@threahq/types"
import type { UserPrincipal } from "../auth/key-service"
import { ChannelRepository, type Channel } from "./repository"

/** Anyone with access to a container switches its memory for the whole workspace. */
export class ChannelService {
  private readonly pool: Pool
  private readonly host: MemoryHost

  constructor(deps: { pool: Pool; host: MemoryHost }) {
    this.pool = deps.pool
    this.host = deps.host
  }

  list(principal: UserPrincipal): Promise<Channel[]> {
    return ChannelRepository.listAccessible(this.pool, this.host.access, principal.workspaceId, principal.userId)
  }

  setMemoryMode(principal: UserPrincipal, channelId: string, memoryMode: MemoryMode): Promise<Channel | null> {
    return ChannelRepository.setMemoryMode(
      this.pool,
      this.host.access,
      principal.workspaceId,
      principal.userId,
      channelId,
      memoryMode
    )
  }
}
