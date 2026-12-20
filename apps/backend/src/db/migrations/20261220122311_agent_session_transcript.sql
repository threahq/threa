SET LOCAL lock_timeout = '5s';

ALTER TABLE agent_sessions
ADD COLUMN IF NOT EXISTS transcript JSONB;

ALTER TABLE agent_sessions
ADD COLUMN IF NOT EXISTS compaction JSONB;

UPDATE queue_messages
SET
  cancelled_at = NOW(),
  process_after = NULL,
  claimed_at = NULL,
  claimed_by = NULL,
  claimed_until = NULL
WHERE queue_name = 'agent.episode_summarize'
  AND completed_at IS NULL
  AND cancelled_at IS NULL;

DELETE FROM queue_tokens
WHERE queue_name = 'agent.episode_summarize';
