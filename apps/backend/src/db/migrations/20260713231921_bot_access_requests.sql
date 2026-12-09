CREATE TABLE IF NOT EXISTS bot_access_requests (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  bot_id TEXT NOT NULL,
  stream_id TEXT NOT NULL,
  delegation_id TEXT,
  bot_name TEXT NOT NULL,
  delegation_title TEXT,
  requested_by_label TEXT,
  status TEXT NOT NULL DEFAULT 'open',
  resolved_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  status_changed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_bot_access_requests_one_open
  ON bot_access_requests (workspace_id, bot_id, stream_id)
  WHERE status = 'open';

CREATE INDEX IF NOT EXISTS idx_bot_access_requests_open
  ON bot_access_requests (workspace_id, stream_id, created_at)
  WHERE status = 'open';
