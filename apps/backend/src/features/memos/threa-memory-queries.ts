import type { MemoryQueryHost } from "@threahq/memory"
import { sql } from "../../db"
import { streamAccess } from "../streams"

export const threaMemoryQueries: MemoryQueryHost = {
  get access() {
    return streamAccess
  },
  sql: {
    sessionStartedAtSql: (_workspaceId, memoAlias) =>
      sql`(SELECT agent_sessions.created_at FROM agent_sessions WHERE agent_sessions.workspace_id = ${sql.raw(memoAlias)}.workspace_id AND agent_sessions.id = ${sql.raw(memoAlias)}.source_session_id)`,
  },
}
