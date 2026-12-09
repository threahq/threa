ALTER TABLE link_previews
  ADD COLUMN IF NOT EXISTS refresh_etag TEXT;
