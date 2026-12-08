-- 1 for the original body; every content edit and the deletion add one, so a
-- reader can tell whether a message changed since it read it.
ALTER TABLE messages ADD COLUMN revision INTEGER NOT NULL DEFAULT 1;
