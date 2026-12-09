ALTER TABLE messages ADD COLUMN IF NOT EXISTS revision INTEGER NOT NULL DEFAULT 1;

UPDATE messages m
SET revision = v.max_version + 1
FROM (SELECT message_id, MAX(version_number) AS max_version FROM message_versions GROUP BY message_id) v
WHERE v.message_id = m.id;
