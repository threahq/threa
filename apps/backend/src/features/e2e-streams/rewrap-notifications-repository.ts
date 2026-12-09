import type { Querier } from "../../db"
import { sql } from "../../db"

export const RewrapNotificationsRepository = {
  async claimSocketNudge(
    db: Querier,
    params: { workspaceId: string; rootStreamId: string; reemitMs: number }
  ): Promise<boolean> {
    const result = await db.query(sql`
      INSERT INTO enclave_rewrap_notifications (workspace_id, root_stream_id, last_socket_emit_at)
      VALUES (${params.workspaceId}, ${params.rootStreamId}, NOW())
      ON CONFLICT (workspace_id, root_stream_id) DO UPDATE
        SET last_socket_emit_at = NOW(), updated_at = NOW()
        WHERE enclave_rewrap_notifications.last_socket_emit_at IS NULL
           OR enclave_rewrap_notifications.last_socket_emit_at
              < NOW() - (${params.reemitMs} || ' milliseconds')::interval
    `)
    return (result.rowCount ?? 0) > 0
  },

  async claimWebpushNudge(
    db: Querier,
    params: { workspaceId: string; rootStreamId: string; reemitMs: number }
  ): Promise<boolean> {
    const result = await db.query(sql`
      INSERT INTO enclave_rewrap_notifications (workspace_id, root_stream_id, last_webpush_emit_at)
      VALUES (${params.workspaceId}, ${params.rootStreamId}, NOW())
      ON CONFLICT (workspace_id, root_stream_id) DO UPDATE
        SET last_webpush_emit_at = NOW(), updated_at = NOW()
        WHERE enclave_rewrap_notifications.last_webpush_emit_at IS NULL
           OR enclave_rewrap_notifications.last_webpush_emit_at
              < NOW() - (${params.reemitMs} || ' milliseconds')::interval
    `)
    return (result.rowCount ?? 0) > 0
  },
}
