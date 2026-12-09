CREATE TABLE message_conversation_state (
  message_id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  stream_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL,
  state TEXT NOT NULL,
  settled_by TEXT,
  settled_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_message_conversation_state_conversation
  ON message_conversation_state (conversation_id, state);

CREATE INDEX idx_message_conversation_state_stream
  ON message_conversation_state (stream_id, state);

CREATE INDEX idx_message_conversation_state_settling_age
  ON message_conversation_state (created_at)
  WHERE state = 'settling';
