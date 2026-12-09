
ALTER TABLE labels ADD COLUMN creator_actor_type TEXT NOT NULL DEFAULT 'user';
ALTER TABLE labels ALTER COLUMN creator_actor_type DROP DEFAULT;

ALTER TABLE label_members ADD COLUMN actor_type TEXT NOT NULL DEFAULT 'user';
ALTER TABLE label_members ALTER COLUMN actor_type DROP DEFAULT;

ALTER TABLE label_assignments ADD COLUMN actor_type TEXT NOT NULL DEFAULT 'user';
ALTER TABLE label_assignments ALTER COLUMN actor_type DROP DEFAULT;
