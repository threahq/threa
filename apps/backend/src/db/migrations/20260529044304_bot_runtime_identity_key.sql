
ALTER TABLE bot_runtime_instances
  ADD COLUMN IF NOT EXISTS public_key TEXT;

ALTER TABLE bot_runtime_instances
  ADD COLUMN IF NOT EXISTS public_key_id TEXT;
