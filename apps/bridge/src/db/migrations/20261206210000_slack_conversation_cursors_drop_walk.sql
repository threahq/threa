-- history_ts alone is the conversation's progress: a walk delivers oldest page first and moves it after every
-- acknowledged page, so a walk in progress has nothing else to record.
ALTER TABLE slack_conversation_cursors
  DROP COLUMN walk_floor_ts,
  DROP COLUMN walk_latest_ts,
  DROP COLUMN walk_top_ts;
