-- tenant_id is the Slack tenant (enterprise id, else team id) and plays workspace_id's role: every query filters on it.

-- version: the install generation, new on every install. Drawn from a sequence so a user who is retired and installs
-- again never gets a version an older job still holds.
CREATE SEQUENCE slack_user_token_versions AS INTEGER;

CREATE TABLE slack_user_tokens (
  tenant_id     TEXT NOT NULL,
  slack_user_id TEXT NOT NULL,
  team_id       TEXT NOT NULL,
  token_sealed  JSONB NOT NULL,
  scopes        TEXT NOT NULL,
  version       INTEGER NOT NULL DEFAULT nextval('slack_user_token_versions'),
  installed_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (tenant_id, slack_user_id)
);

CREATE TABLE slack_installation (
  tenant_id       TEXT PRIMARY KEY,
  team_url        TEXT NOT NULL,
  users_synced_at TIMESTAMPTZ,
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- status: received | delivered | skipped | dead
CREATE TABLE slack_events (
  id           TEXT PRIMARY KEY,
  tenant_id    TEXT NOT NULL,
  event_id     TEXT NOT NULL,
  event_type   TEXT NOT NULL,
  payload      JSONB NOT NULL,
  status       TEXT NOT NULL DEFAULT 'received',
  last_error   TEXT,
  received_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  processed_at TIMESTAMPTZ,
  UNIQUE (tenant_id, event_id)
);

CREATE TABLE slack_users (
  tenant_id         TEXT NOT NULL,
  slack_user_id     TEXT NOT NULL,
  team_id           TEXT NOT NULL,
  name              TEXT NOT NULL,
  timezone          TEXT,
  locale            TEXT,
  is_bot            BOOLEAN NOT NULL DEFAULT FALSE,
  guest             BOOLEAN NOT NULL DEFAULT FALSE,
  external          BOOLEAN NOT NULL DEFAULT FALSE,
  deleted           BOOLEAN NOT NULL DEFAULT FALSE,
  updated_version   BIGINT NOT NULL,
  delivered_version BIGINT NOT NULL DEFAULT 0,
  synced_at         TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (tenant_id, slack_user_id)
);

-- kind: channel | dm | group_dm
CREATE TABLE slack_channels (
  tenant_id     TEXT NOT NULL,
  channel_id    TEXT NOT NULL,
  kind          TEXT NOT NULL,
  is_private    BOOLEAN NOT NULL,
  is_ext_shared BOOLEAN NOT NULL,
  name          TEXT,
  synced_at     TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (tenant_id, channel_id)
);

-- history_ts: every top-level message up to it was acknowledged by memory in a finished walk.
-- walk_*: the walk in progress, newest page first: its exclusive lower bound, the oldest ts acknowledged so far (the
-- next page's exclusive upper bound) and the newest ts it read, which becomes history_ts when it finishes.
CREATE TABLE slack_conversation_cursors (
  tenant_id        TEXT NOT NULL,
  channel_id       TEXT NOT NULL,
  history_ts       TEXT,
  walk_floor_ts    TEXT,
  walk_latest_ts   TEXT,
  walk_top_ts      TEXT,
  backfill_done_at TIMESTAMPTZ,
  version          INTEGER NOT NULL DEFAULT 0,
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (tenant_id, channel_id)
);

CREATE TABLE slack_thread_cursors (
  tenant_id       TEXT NOT NULL,
  channel_id      TEXT NOT NULL,
  thread_ts       TEXT NOT NULL,
  latest_reply_ts TEXT NOT NULL,
  PRIMARY KEY (tenant_id, channel_id, thread_ts)
);

CREATE TABLE slack_oauth_states (
  id          TEXT PRIMARY KEY,
  tenant_id   TEXT NOT NULL,
  state_hash  TEXT NOT NULL UNIQUE,
  expires_at  TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
