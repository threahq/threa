-- Who owes an action item and by when, when its conversation made that clear. Null on every other knowledge type.
ALTER TABLE memos
  ADD COLUMN IF NOT EXISTS owner_user_id TEXT,
  ADD COLUMN IF NOT EXISTS due_at TIMESTAMPTZ;
