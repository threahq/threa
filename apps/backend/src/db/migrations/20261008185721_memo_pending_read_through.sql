ALTER TABLE memo_pending_items
ADD COLUMN IF NOT EXISTS read_through TIMESTAMPTZ;
