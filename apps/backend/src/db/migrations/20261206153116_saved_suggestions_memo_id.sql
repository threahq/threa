-- Suggestions come from captured action_item memos: memo_id names the memo a
-- suggestion was made from, NULL on rows made before. One row per owner and
-- memo, so a retried capture inserts nothing new.
--
-- Dismissed rows no longer feed a prompt, and nothing reads by conversation
-- alone any more (idx_saved_suggestions_dedup leads with the same columns), so
-- both indexes go. The dedup index stays: a row with the same title in the
-- conversation still blocks a duplicate, and replicas on the previous release
-- insert with ON CONFLICT on its columns.

ALTER TABLE saved_suggestions ADD COLUMN IF NOT EXISTS memo_id TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_saved_suggestions_memo
    ON saved_suggestions (workspace_id, user_id, memo_id)
    WHERE memo_id IS NOT NULL;

DROP INDEX IF EXISTS idx_saved_suggestions_dismissed;

DROP INDEX IF EXISTS idx_saved_suggestions_conversation;
