-- A mirrored conversation taken off the allowlist. Memory hides it while the row exists and deletes its data once
-- purge_after passes; putting it back on the list first shows it again and drops the row.
CREATE TABLE slack_channel_removals (
  tenant_id   TEXT NOT NULL,
  channel_id  TEXT NOT NULL,
  marked_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  purge_after TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (tenant_id, channel_id)
);
