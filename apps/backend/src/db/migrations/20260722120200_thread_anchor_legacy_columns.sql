ALTER TABLE streams DROP COLUMN IF EXISTS parent_message_id;

ALTER TABLE messages DROP COLUMN IF EXISTS reply_count;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'scheduled_messages'
      AND column_name = 'parent_message_id'
  ) AND NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'scheduled_messages'
      AND column_name = 'parent_anchor_id'
  ) THEN
    ALTER TABLE scheduled_messages RENAME COLUMN parent_message_id TO parent_anchor_id;
  END IF;
END
$$;
