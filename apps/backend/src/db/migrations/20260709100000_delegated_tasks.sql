CREATE TABLE IF NOT EXISTS delegated_tasks (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  stream_id TEXT NOT NULL,
  session_id TEXT,
  source_conversation_id TEXT,
  created_by_kind TEXT NOT NULL,
  created_by_id TEXT NOT NULL,
  title TEXT NOT NULL,
  brief TEXT NOT NULL,
  context_refs JSONB NOT NULL DEFAULT '[]'::jsonb,
  status TEXT NOT NULL DEFAULT 'open',
  claim_token_hash TEXT,
  claim_expires_at TIMESTAMPTZ,
  claimed_by_label TEXT,
  result_message_id TEXT,
  status_note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  status_changed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_delegated_tasks_open
  ON delegated_tasks (workspace_id, created_at)
  WHERE status = 'open';

CREATE INDEX IF NOT EXISTS idx_delegated_tasks_claim_expiry
  ON delegated_tasks (claim_expires_at)
  WHERE status IN ('claimed', 'running');

CREATE INDEX IF NOT EXISTS idx_delegated_tasks_stream
  ON delegated_tasks (workspace_id, stream_id, created_at DESC);
