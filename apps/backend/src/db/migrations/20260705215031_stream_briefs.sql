
CREATE TABLE IF NOT EXISTS stream_briefs (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  stream_id TEXT NOT NULL,
  content TEXT NOT NULL,
  version INT NOT NULL,
  updated_by_kind TEXT NOT NULL,
  updated_by_id TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_stream_briefs_stream
  ON stream_briefs (stream_id);

CREATE TABLE IF NOT EXISTS stream_brief_revisions (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  brief_id TEXT NOT NULL,
  stream_id TEXT NOT NULL,
  version INT NOT NULL,
  content TEXT NOT NULL,
  updated_by_kind TEXT NOT NULL,
  updated_by_id TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_stream_brief_revisions_brief
  ON stream_brief_revisions (brief_id, version DESC);
