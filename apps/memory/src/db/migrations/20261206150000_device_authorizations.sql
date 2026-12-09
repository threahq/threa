
CREATE TABLE device_authorizations (
  id                   TEXT PRIMARY KEY,
  device_code_hash     TEXT NOT NULL UNIQUE,
  user_code            TEXT NOT NULL,
  client_id            TEXT NOT NULL,
  requested_host       TEXT,
  status               TEXT NOT NULL DEFAULT 'pending',
  link_token_hash      TEXT UNIQUE,
  browser_binding_hash TEXT,
  finish_nonce_hash    TEXT UNIQUE,
  workspace_id         TEXT,
  user_id              TEXT,
  vouched_by_key_id    TEXT,
  interval_seconds     INTEGER NOT NULL,
  last_polled_at       TIMESTAMPTZ,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at           TIMESTAMPTZ NOT NULL,
  vouched_at           TIMESTAMPTZ,
  approved_at          TIMESTAMPTZ,
  claimed_at           TIMESTAMPTZ
);

CREATE UNIQUE INDEX uq_device_authorizations_pending_code ON device_authorizations (user_code) WHERE status = 'pending';
CREATE INDEX idx_device_authorizations_expires ON device_authorizations (expires_at);

ALTER TABLE personal_keys
  ADD COLUMN device_authorization_id TEXT,
  ADD COLUMN vouched_by_key_id TEXT;
