
ALTER TABLE saved_suggestions ADD COLUMN IF NOT EXISTS memo_id TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_saved_suggestions_memo
    ON saved_suggestions (workspace_id, user_id, memo_id)
    WHERE memo_id IS NOT NULL;

DROP INDEX IF EXISTS idx_saved_suggestions_dismissed;

DROP INDEX IF EXISTS idx_saved_suggestions_conversation;
