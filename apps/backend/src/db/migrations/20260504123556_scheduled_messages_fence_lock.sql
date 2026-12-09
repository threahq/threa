
ALTER TABLE scheduled_messages DROP COLUMN IF EXISTS edit_lock_owner_id;
ALTER TABLE scheduled_messages RENAME COLUMN edit_lock_expires_at TO edit_active_until;
