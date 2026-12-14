ALTER TABLE user_api_keys ADD COLUMN IF NOT EXISTS created_by_key_id TEXT;

CREATE INDEX IF NOT EXISTS idx_user_api_keys_created_by_key
  ON user_api_keys (workspace_id, created_by_key_id)
  WHERE created_by_key_id IS NOT NULL;

ALTER TABLE bot_api_keys ADD COLUMN IF NOT EXISTS created_by_key_id TEXT;

CREATE INDEX IF NOT EXISTS idx_bot_api_keys_created_by_key
  ON bot_api_keys (workspace_id, created_by_key_id)
  WHERE created_by_key_id IS NOT NULL;

ALTER TABLE incoming_webhooks ADD COLUMN IF NOT EXISTS created_by_key_id TEXT;

CREATE INDEX IF NOT EXISTS idx_incoming_webhooks_created_by_key
  ON incoming_webhooks (workspace_id, created_by_key_id)
  WHERE created_by_key_id IS NOT NULL;
