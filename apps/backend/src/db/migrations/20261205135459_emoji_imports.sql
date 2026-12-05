-- An emoji pack import: a source folder or manifest read into candidate items the importer
-- reviews and confirms. Workflow state only; confirmed emoji live in custom_emojis.

CREATE TABLE IF NOT EXISTS emoji_imports (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    created_by TEXT NOT NULL,
    source_url TEXT NOT NULL,
    source JSONB NOT NULL,
    status TEXT NOT NULL,
    failure_code TEXT,
    found_count INTEGER,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_emoji_imports_created_at ON emoji_imports (created_at);

-- emoji_id is the custom emoji id the candidate becomes on confirm; its image is
-- stored under that id from staging on. The image comes from a repository blob
-- (source_sha) or an absolute URL (source_url); source_ref is what the member sees.
CREATE TABLE IF NOT EXISTS emoji_import_items (
    emoji_id TEXT NOT NULL,
    workspace_id TEXT NOT NULL,
    import_id TEXT NOT NULL,
    position INTEGER NOT NULL,
    source_ref TEXT NOT NULL,
    source_sha TEXT,
    source_url TEXT,
    name TEXT NOT NULL,
    status TEXT NOT NULL,
    failure_code TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (workspace_id, emoji_id)
);

CREATE INDEX IF NOT EXISTS idx_emoji_import_items_import_position ON emoji_import_items (import_id, position);
