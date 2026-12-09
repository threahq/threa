
ALTER TABLE member_activity ADD COLUMN actor_type TEXT;
UPDATE member_activity SET actor_type = 'member' WHERE actor_type IS NULL;
ALTER TABLE member_activity ALTER COLUMN actor_type SET NOT NULL;
