CREATE TABLE slack_channel_removals (
  tenant_id   TEXT NOT NULL,
  channel_id  TEXT NOT NULL,
  marked_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  purge_after TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (tenant_id, channel_id)
);
