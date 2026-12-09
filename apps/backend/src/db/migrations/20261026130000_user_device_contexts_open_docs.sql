ALTER TABLE user_device_contexts ADD COLUMN IF NOT EXISTS open_doc_ids TEXT[] NOT NULL DEFAULT '{}';
