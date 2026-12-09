ALTER TABLE user_api_keys ADD COLUMN IF NOT EXISTS api_version TEXT;
ALTER TABLE bot_api_keys ADD COLUMN IF NOT EXISTS api_version TEXT;

UPDATE user_api_keys SET api_version = '2026-07-12' WHERE api_version IS NULL;
UPDATE bot_api_keys SET api_version = '2026-07-12' WHERE api_version IS NULL;
