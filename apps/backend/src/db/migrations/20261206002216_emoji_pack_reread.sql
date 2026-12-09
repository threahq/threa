
ALTER TABLE custom_emojis ADD COLUMN IF NOT EXISTS image_id TEXT;

CREATE TABLE IF NOT EXISTS emoji_pack_skips (
    workspace_id TEXT NOT NULL,
    pack_url TEXT NOT NULL,
    pack_file TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (workspace_id, pack_url, pack_file)
);

ALTER TABLE emoji_import_items
    ADD COLUMN IF NOT EXISTS replaces_emoji_id TEXT,
    ADD COLUMN IF NOT EXISTS replaces_image_id TEXT,
    ADD COLUMN IF NOT EXISTS skipped_before BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE emoji_imports ADD COLUMN IF NOT EXISTS gone_emoji_ids TEXT[] NOT NULL DEFAULT '{}';
