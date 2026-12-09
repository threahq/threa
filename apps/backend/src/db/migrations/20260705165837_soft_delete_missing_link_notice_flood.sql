
UPDATE messages
SET deleted_at = NOW()
WHERE author_type = 'system'
  AND metadata @> '{"bot_runtime.notice":"missing_session_link"}'::jsonb
  AND deleted_at IS NULL;
