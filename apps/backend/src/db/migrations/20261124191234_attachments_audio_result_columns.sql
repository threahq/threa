
ALTER TABLE attachments ADD COLUMN IF NOT EXISTS normalized_audio_storage_path TEXT;
ALTER TABLE attachments ADD COLUMN IF NOT EXISTS duration_ms INTEGER;
ALTER TABLE attachments ADD COLUMN IF NOT EXISTS waveform TEXT;
