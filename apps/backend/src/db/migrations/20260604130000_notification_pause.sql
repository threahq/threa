ALTER TABLE users ADD COLUMN IF NOT EXISTS status_pauses_notifications BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE users ADD COLUMN IF NOT EXISTS notifications_paused_until TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN IF NOT EXISTS notifications_paused_indefinitely BOOLEAN NOT NULL DEFAULT false;
