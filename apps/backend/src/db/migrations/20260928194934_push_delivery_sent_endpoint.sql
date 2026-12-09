ALTER TABLE push_deliveries ADD COLUMN IF NOT EXISTS sent_endpoint_hash TEXT;

CREATE INDEX IF NOT EXISTS idx_push_deliveries_sent_endpoint
  ON push_deliveries (workspace_id, sent_endpoint_hash, sent_topic);

DROP INDEX IF EXISTS idx_push_deliveries_subscription;
