/** A `stream_members` row: participation only. Read access is decided by the access rule, never by this row alone (INV-62). */
export interface RecordStreamMember {
  workspaceId: string
  streamId: string
  memberId: string
}
