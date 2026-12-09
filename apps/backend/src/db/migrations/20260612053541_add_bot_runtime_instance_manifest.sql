
ALTER TABLE bot_runtime_instances
ADD COLUMN IF NOT EXISTS manifest JSONB;
