-- Where an imported custom emoji came from. An import is swept a day after it was made, so
-- the origin is kept on the emoji: pack_source is the import's resolved source (a GitHub
-- folder or manifest with its ref and path, or a manifest URL), pack_file the image's path
-- or URL in it, pack_sha the git blob id the file had when it was imported (null when the
-- source gave none). All are null for an emoji uploaded by hand.

ALTER TABLE custom_emojis
    ADD COLUMN IF NOT EXISTS pack_source JSONB,
    ADD COLUMN IF NOT EXISTS pack_file TEXT,
    ADD COLUMN IF NOT EXISTS pack_sha TEXT;

-- Emoji of imports that have not been swept yet.
UPDATE custom_emojis AS emoji
SET pack_source = origin.source - 'refAndPath',
    pack_file = item.source_ref,
    pack_sha = item.source_sha
FROM emoji_import_items AS item
JOIN emoji_imports AS origin ON origin.id = item.import_id AND origin.workspace_id = item.workspace_id
WHERE item.workspace_id = emoji.workspace_id
  AND item.emoji_id = emoji.id
  AND item.status = 'imported'
  AND emoji.pack_source IS NULL;
