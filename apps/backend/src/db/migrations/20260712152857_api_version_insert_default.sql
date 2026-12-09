ALTER TABLE user_api_keys ALTER COLUMN api_version SET DEFAULT '2026-07-12';
ALTER TABLE bot_api_keys ALTER COLUMN api_version SET DEFAULT '2026-07-12';

UPDATE user_api_keys SET api_version = '2026-07-12' WHERE api_version IS NULL;
UPDATE bot_api_keys SET api_version = '2026-07-12' WHERE api_version IS NULL;
