CREATE TABLE IF NOT EXISTS decision_requests (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  stream_id TEXT NOT NULL,
  requester_bot_id TEXT,
  requester_runtime_session_id TEXT,
  requester_invocation_id TEXT,
  title TEXT NOT NULL,
  body_markdown TEXT,
  options JSONB NOT NULL,
  allow_note BOOLEAN NOT NULL DEFAULT false,
  external_ref TEXT,
  status TEXT NOT NULL DEFAULT 'open',
  resolution JSONB,
  expires_at TIMESTAMPTZ,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_decision_requests_workspace_stream
  ON decision_requests (workspace_id, stream_id);

CREATE INDEX IF NOT EXISTS idx_decision_requests_expiring
  ON decision_requests (expires_at)
  WHERE status = 'open';
