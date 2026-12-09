
ALTER TABLE board_views
    ADD COLUMN IF NOT EXISTS scope_label_ids TEXT[] NOT NULL DEFAULT '{}',
    ADD COLUMN IF NOT EXISTS exclude_stream_ids TEXT[] NOT NULL DEFAULT '{}',
    ADD COLUMN IF NOT EXISTS exclude_stream_types TEXT[] NOT NULL DEFAULT '{}',
    ADD COLUMN IF NOT EXISTS exclude_label_ids TEXT[] NOT NULL DEFAULT '{}';
