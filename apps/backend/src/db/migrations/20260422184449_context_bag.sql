
CREATE TABLE IF NOT EXISTS stream_context_attachments (
  id            TEXT PRIMARY KEY,
  workspace_id  TEXT NOT NULL,
  stream_id     TEXT NOT NULL,
  intent        TEXT NOT NULL,
  refs          JSONB NOT NULL,
  last_rendered JSONB,
  created_by    TEXT NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_sca_stream ON stream_context_attachments (stream_id);
CREATE INDEX IF NOT EXISTS idx_sca_workspace ON stream_context_attachments (workspace_id);

CREATE TABLE IF NOT EXISTS context_summaries (
  id           TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  ref_kind     TEXT NOT NULL,
  ref_key      TEXT NOT NULL,
  fingerprint  TEXT NOT NULL,
  inputs       JSONB NOT NULL,
  summary_text TEXT NOT NULL,
  model        TEXT NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_cs_lookup
  ON context_summaries (workspace_id, ref_kind, ref_key, fingerprint);
