
CREATE TABLE emoji_usage (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    interaction_type TEXT NOT NULL,
    shortcode TEXT NOT NULL,
    occurrence_count INT NOT NULL DEFAULT 1,
    source_id TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_emoji_usage_weights
    ON emoji_usage (workspace_id, user_id, interaction_type, created_at DESC)
    INCLUDE (shortcode, occurrence_count);
