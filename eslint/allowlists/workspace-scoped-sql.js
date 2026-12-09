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

export const workspaceIdNullableTables = {
  threa: {
    access_log: "workspace-less auth-surface rows (20260718121300_access_log.sql)",
    cron_schedules: "system-wide schedules belong to no workspace (20260120070234_cron_schedules.sql)",
    cron_ticks: "a tick copies its schedule's workspace_id, NULL when system-wide (20260120070234_cron_schedules.sql)",
    personas: "system personas belong to no workspace (20251210155323_core_schema.sql)",
  },
  memoryService: {
    cron_schedules: "system-wide schedules belong to no workspace (20261206120000_platform_slim_baseline.sql)",
    cron_ticks:
      "a tick copies its schedule's workspace_id, NULL when system-wide (20261206120000_platform_slim_baseline.sql)",
    device_authorizations:
      "a device grant has no workspace until an identity integration vouches for it (20261206150000_device_authorizations.sql)",
  },
}

export const unscopedSqlAllowlist = {}
