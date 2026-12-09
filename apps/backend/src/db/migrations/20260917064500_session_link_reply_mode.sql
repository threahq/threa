ALTER TABLE bot_runtime_session_links ADD COLUMN IF NOT EXISTS reply_mode TEXT NOT NULL DEFAULT 'flat';
