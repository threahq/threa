import type { Querier } from "../../../db"

export interface SharingStream {
  id: string
  workspaceId: string
}

export type FindStreamForSharing = (db: Querier, id: string) => Promise<SharingStream | null>

export type CanReadStream = (db: Querier, workspaceId: string, streamId: string, userId: string) => Promise<boolean>
