export const ARCHIVE_STATUSES = ["active", "archived"] as const
export type ArchiveStatus = (typeof ARCHIVE_STATUSES)[number]

export function parseArchiveStatusFilter(archiveStatus?: ArchiveStatus[]): {
  includeActive: boolean
  includeArchived: boolean
  filterAll: boolean
} {
  const includeActive = !archiveStatus || archiveStatus.length === 0 || archiveStatus.includes("active")
  const includeArchived = archiveStatus?.includes("archived") ?? false
  const filterAll = includeActive && includeArchived

  return { includeActive, includeArchived, filterAll }
}

export const MAX_STREAM_CHAIN_DEPTH = 32

export function effectivelyArchivedSql(alias: string): string {
  return `EXISTS (
    WITH RECURSIVE archival_chain AS (
      SELECT c0.workspace_id, c0.parent_stream_id, c0.archived_at, 0 AS depth
      FROM streams c0
      WHERE c0.id = ${alias}.id AND c0.workspace_id = ${alias}.workspace_id
      UNION ALL
      SELECT p.workspace_id, p.parent_stream_id, p.archived_at, c.depth + 1
      FROM archival_chain c
      JOIN streams p ON p.id = c.parent_stream_id AND p.workspace_id = c.workspace_id
      WHERE c.depth < ${MAX_STREAM_CHAIN_DEPTH}
    )
    SELECT 1 FROM archival_chain WHERE archival_chain.archived_at IS NOT NULL
  )`
}

export function archiveStatusSql(
  alias: string,
  archiveStatus?: ArchiveStatus[],
  options?: { archivedIncludesSealed?: boolean }
): string {
  const { includeArchived, filterAll } = parseArchiveStatusFilter(archiveStatus)
  if (filterAll) return "TRUE"
  const sealed = effectivelyArchivedSql(alias)
  if (!includeArchived) return `NOT ${sealed}`
  return options?.archivedIncludesSealed ? sealed : `${alias}.archived_at IS NOT NULL`
}

export function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, (char) => `\\${char}`)
}
