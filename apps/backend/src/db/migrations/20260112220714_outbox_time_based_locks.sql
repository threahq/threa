
ALTER TABLE outbox_listeners
  ADD COLUMN IF NOT EXISTS locked_until TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS lock_run_id TEXT;

CREATE INDEX IF NOT EXISTS idx_outbox_listeners_lock
  ON outbox_listeners (listener_id, locked_until);
