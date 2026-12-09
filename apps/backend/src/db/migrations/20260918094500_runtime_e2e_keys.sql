
CREATE TABLE runtime_e2e_keys (
  workspace_id TEXT NOT NULL,
  key_id TEXT NOT NULL,
  public_key TEXT NOT NULL,
  stream_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (workspace_id, key_id)
);

CREATE TABLE runtime_e2e_key_holders (
  workspace_id TEXT NOT NULL,
  key_id TEXT NOT NULL,
  bot_id TEXT NOT NULL,
  instance_id TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (workspace_id, bot_id, instance_id, key_id)
);

CREATE INDEX idx_runtime_e2e_key_holders_bot ON runtime_e2e_key_holders (workspace_id, bot_id);

INSERT INTO runtime_e2e_keys (workspace_id, key_id, public_key)
SELECT DISTINCT ON (workspace_id, public_key_id) workspace_id, public_key_id, public_key
FROM bot_runtime_instances
WHERE public_key IS NOT NULL AND public_key_id IS NOT NULL
ORDER BY workspace_id, public_key_id, last_seen_at DESC;

INSERT INTO runtime_e2e_key_holders (workspace_id, key_id, bot_id, instance_id)
SELECT i.workspace_id, i.public_key_id, i.bot_id, i.instance_id
FROM bot_runtime_instances i
JOIN runtime_e2e_keys k
  ON k.workspace_id = i.workspace_id
 AND k.key_id = i.public_key_id
 AND k.public_key = i.public_key
ON CONFLICT DO NOTHING;
