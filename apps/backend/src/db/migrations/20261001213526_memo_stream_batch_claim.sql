ALTER TABLE memo_stream_state
ADD COLUMN IF NOT EXISTS batch_claim_token TEXT,
ADD COLUMN IF NOT EXISTS batch_claim_expires_at TIMESTAMPTZ;
