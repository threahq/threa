
CREATE TABLE IF NOT EXISTS voice_sessions (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  model TEXT NOT NULL,
  provider TEXT NOT NULL,
  region TEXT NOT NULL,
  language TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  total_audio_ms INTEGER NOT NULL DEFAULT 0 CHECK (total_audio_ms >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  finished_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_voice_sessions_user_status
  ON voice_sessions (workspace_id, user_id, status);

CREATE INDEX IF NOT EXISTS idx_voice_sessions_expiry
  ON voice_sessions (status, expires_at);
