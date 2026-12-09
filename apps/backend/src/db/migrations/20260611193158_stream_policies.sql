
CREATE TABLE IF NOT EXISTS stream_policies (
    stream_id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    allowed_tool_categories TEXT[] NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO stream_policies (stream_id, workspace_id, allowed_tool_categories)
SELECT stream_id, workspace_id, allowed_tool_categories
FROM e2e_streams
WHERE allowed_tool_categories IS NOT NULL
ON CONFLICT (stream_id) DO NOTHING;

ALTER TABLE e2e_streams
    DROP COLUMN IF EXISTS allowed_tool_categories;
