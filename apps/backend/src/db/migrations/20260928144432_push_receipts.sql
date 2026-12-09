ALTER TABLE push_subscriptions ADD COLUMN IF NOT EXISTS receipt_version INTEGER;

CREATE TABLE IF NOT EXISTS push_receipts (
  id                    TEXT PRIMARY KEY,
  workspace_id          TEXT NOT NULL,
  user_id               TEXT NOT NULL,
  scope                 TEXT NOT NULL,
  delivery_id           TEXT,
  test_id               TEXT,
  subscription_id       TEXT NOT NULL,
  device_key            TEXT,
  user_agent            TEXT,
  stream_id             TEXT,
  token_hash            TEXT,
  capability_expires_at TIMESTAMPTZ,
  provider_outcome      TEXT,
  provider_status_code  INTEGER,
  received_at           TIMESTAMPTZ,
  outcome               TEXT,
  outcome_reason        TEXT,
  outcome_at            TIMESTAMPTZ,
  revoked_at            TIMESTAMPTZ,
  retain_until          TIMESTAMPTZ NOT NULL,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_push_receipts_token_hash
  ON push_receipts (token_hash) WHERE token_hash IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_push_receipts_delivery
  ON push_receipts (workspace_id, delivery_id) WHERE delivery_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_push_receipts_test_device
  ON push_receipts (workspace_id, test_id, subscription_id) WHERE test_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_push_receipts_retain_until
  ON push_receipts (retain_until);
