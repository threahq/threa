ALTER TABLE push_deliveries ADD COLUMN IF NOT EXISTS sent_topic TEXT;
ALTER TABLE push_deliveries ADD COLUMN IF NOT EXISTS sent_with_receipt BOOLEAN;

CREATE INDEX IF NOT EXISTS idx_push_deliveries_subscription
  ON push_deliveries (subscription_id, subscription_generation);

CREATE INDEX IF NOT EXISTS idx_push_receipts_delivery_capability_expiry
  ON push_receipts (capability_expires_at) WHERE scope = 'delivery';
