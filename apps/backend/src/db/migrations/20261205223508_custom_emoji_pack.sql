
ALTER TABLE custom_emojis
    ADD COLUMN IF NOT EXISTS pack_source JSONB,
    ADD COLUMN IF NOT EXISTS pack_file TEXT,
    ADD COLUMN IF NOT EXISTS pack_sha TEXT;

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
