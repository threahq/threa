ALTER TABLE memos
  ADD COLUMN earliest_source_at TIMESTAMPTZ,
  ADD COLUMN latest_source_at TIMESTAMPTZ;
