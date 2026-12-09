
CREATE TABLE IF NOT EXISTS calls (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  stream_id TEXT NOT NULL,
  started_by TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  mode TEXT NOT NULL,
  media_transport TEXT NOT NULL DEFAULT 'sfu',
  chat_stream_id TEXT,
  sharing_endpoint_id TEXT,
  grace_deadline TIMESTAMPTZ,
  ended_reason TEXT,
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ended_at TIMESTAMPTZ,
  status_changed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_calls_active_per_stream
  ON calls (workspace_id, stream_id)
  WHERE status IN ('active', 'empty_grace');

CREATE INDEX IF NOT EXISTS idx_calls_grace_deadline
  ON calls (grace_deadline)
  WHERE status = 'empty_grace';

CREATE TABLE IF NOT EXISTS call_invitations (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  call_id TEXT NOT NULL,
  invitee_user_id TEXT NOT NULL,
  inviter_user_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'ringing',
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  status_changed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_call_invitations_ring_expiry
  ON call_invitations (expires_at)
  WHERE status = 'ringing';

CREATE INDEX IF NOT EXISTS idx_call_invitations_call_invitee
  ON call_invitations (workspace_id, call_id, invitee_user_id);

CREATE TABLE IF NOT EXISTS call_participants (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  call_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'joined',
  invited_by TEXT,
  removed_by TEXT,
  joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  left_at TIMESTAMPTZ,
  status_changed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (workspace_id, call_id, user_id)
);

CREATE TABLE IF NOT EXISTS call_endpoints (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  call_id TEXT NOT NULL,
  participant_id TEXT NOT NULL,
  epoch INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'connected',
  lease_expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  status_changed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_call_endpoints_live_per_participant
  ON call_endpoints (workspace_id, call_id, participant_id)
  WHERE status IN ('connected', 'reconnecting');

CREATE INDEX IF NOT EXISTS idx_call_endpoints_lease_expiry
  ON call_endpoints (lease_expires_at)
  WHERE status IN ('connected', 'reconnecting');
