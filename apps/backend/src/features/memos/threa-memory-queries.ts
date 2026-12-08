import type { MemoryQueryHost } from "@threahq/memory"
import { sql } from "../../db"
import { streamAccess } from "../streams"

export const threaMemoryQueries: MemoryQueryHost = {
  // A getter: the streams barrel reaches this module through a cycle, so `streamAccess` is unset at load.
  get access() {
    return streamAccess
  },
  sql: {
    sessionStartedAtSql: (_workspaceId, memoAlias) =>
      sql`(SELECT agent_sessions.created_at FROM agent_sessions WHERE agent_sessions.workspace_id = ${sql.raw(memoAlias)}.workspace_id AND agent_sessions.id = ${sql.raw(memoAlias)}.source_session_id)`,
  },
}
