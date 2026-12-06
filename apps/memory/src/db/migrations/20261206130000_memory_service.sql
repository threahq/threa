-- A workspace exists through its integration key; there is no workspaces table.

CREATE TABLE ingest_refs (
  workspace_id     TEXT NOT NULL,
  source           TEXT NOT NULL,
  kind             TEXT NOT NULL,
  external_id      TEXT NOT NULL,
  record_id        TEXT NOT NULL,
  state            TEXT NOT NULL,
  external_version BIGINT NOT NULL,
  members_version  BIGINT NOT NULL DEFAULT 0,
  permalink        TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (workspace_id, source, kind, external_id)
);
CREATE UNIQUE INDEX uq_ingest_refs_record ON ingest_refs (workspace_id, record_id);

CREATE TABLE ingest_users (
  workspace_id     TEXT NOT NULL,
  user_id          TEXT NOT NULL,
  source           TEXT NOT NULL,
  external_version BIGINT NOT NULL,
  guest            BOOLEAN NOT NULL,
  external         BOOLEAN NOT NULL,
  deactivated_at   TIMESTAMPTZ,
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (workspace_id, user_id)
);

CREATE TABLE integration_keys (
  id           TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  source       TEXT NOT NULL,
  key_prefix   TEXT NOT NULL,
  key_hash     TEXT NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  revoked_at   TIMESTAMPTZ,
  last_used_at TIMESTAMPTZ
);
CREATE INDEX idx_integration_keys_prefix ON integration_keys (key_prefix) WHERE revoked_at IS NULL;
CREATE UNIQUE INDEX uq_integration_keys_active ON integration_keys (workspace_id, source) WHERE revoked_at IS NULL;

CREATE TABLE personal_keys (
  id           TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  user_id      TEXT NOT NULL,
  key_prefix   TEXT NOT NULL,
  key_hash     TEXT NOT NULL,
  created_via  TEXT NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  revoked_at   TIMESTAMPTZ,
  last_used_at TIMESTAMPTZ
);
CREATE INDEX idx_personal_keys_prefix ON personal_keys (key_prefix) WHERE revoked_at IS NULL;
CREATE INDEX idx_personal_keys_user ON personal_keys (workspace_id, user_id) WHERE revoked_at IS NULL;

CREATE TABLE ai_daily_spend (
  workspace_id    TEXT NOT NULL,
  day             DATE NOT NULL,
  spent_micro_usd BIGINT NOT NULL,
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (workspace_id, day)
);
