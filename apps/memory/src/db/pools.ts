import type { Pool } from "pg"
import {
  createDatabasePools,
  sql,
  SystemScopeRoles,
  withWorkspaceScope,
  type DatabasePools,
} from "@threahq/backend-common"

export function createMemoryDatabasePools(
  connectionString: string,
  options: { mainMax: number; enforceRls: boolean; onMissingScope?: (error: Error) => void }
): DatabasePools {
  return createDatabasePools(connectionString, {
    ...options,
    listenMax: 2,
    realtimeMax: 1,
    systemRole: SystemScopeRoles.TABLE_OWNER,
  })
}

export async function assertSystemScopeSeesEveryRow(pool: Pool): Promise<void> {
  const result = await pool.query<{ table: string }>(`
    SELECT c.relname AS table
    FROM pg_class c
    WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p') AND row_security_active(c.oid)
    ORDER BY 1
  `)
  if (result.rows.length === 0) return
  throw new Error(
    `Row-level security binds system scope on ${result.rows.map((row) => row.table).join(", ")}: ` +
      "the database login must own these tables, and none may FORCE ROW LEVEL SECURITY"
  )
}

const BOOT_PROBE_WORKSPACE = "boot-probe"

export async function assertWorkspaceScopeCanQuery(pool: Pool): Promise<void> {
  await withWorkspaceScope(BOOT_PROBE_WORKSPACE, () =>
    pool.query(sql`SELECT 1 FROM messages WHERE workspace_id = ${BOOT_PROBE_WORKSPACE} LIMIT 0`)
  )
}
