
ALTER TABLE memo_pending_items
ADD COLUMN IF NOT EXISTS classified_fingerprint TEXT;
