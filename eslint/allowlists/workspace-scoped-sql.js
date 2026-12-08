export const workspaceIdExemptTables = {
  workspaces: "the root: its id is the workspace id",
  umzug_migrations: "migration runner metadata",
  outbox: "global delivery log; the workspace rides in the event payload",
  outbox_dead_letters: "outbox delivery failures, keyed by listener and outbox event id",
  outbox_listeners: "per-listener outbox cursors, keyed by listener id",
  backfill_chunks: "keyed by run_id; backfill_runs carries the workspace_id",
  socket_io_attachments: "Socket.IO postgres adapter payload spill table",
  sync_log_sweep_state: "singleton cursor of the outbox reconciliation sweep",
  enclave_runtimes: "global infra: enclave instances serve every workspace (INV-8 auth/infra exception)",
}

export const unscopedSqlAllowlist = {}
