-- Reading a pack again, to find what changed in it since it was imported.
--
-- image_id: an emoji whose file changed takes the image staged for it, and keeps its own id.
-- It names the stored image once that is no longer the one under the emoji's id.
--
-- emoji_pack_skips: the files of a pack somebody chose not to import, so a later read offers
-- them as skipped rather than new. pack_url is the pack's link as clients see it.
--
-- replaces_emoji_id: the emoji that already holds an import item's file, and replaces_image_id
-- the image that emoji had when the pack was read. skipped_before: the file was in
-- emoji_pack_skips when the pack was read. gone_emoji_ids: the pack's emoji whose file the pack
-- no longer lists.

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
