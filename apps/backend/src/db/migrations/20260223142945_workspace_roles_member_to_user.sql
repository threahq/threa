
UPDATE users
SET role = 'user'
WHERE role = 'member';

ALTER TABLE users
ALTER COLUMN role SET DEFAULT 'user';

UPDATE workspace_invitations
SET role = 'user'
WHERE role = 'member';

ALTER TABLE workspace_invitations
ALTER COLUMN role SET DEFAULT 'user';

UPDATE messages
SET author_type = 'user'
WHERE author_type = 'member';

UPDATE stream_events
SET actor_type = 'user'
WHERE actor_type = 'member';

DO $$
BEGIN
  IF to_regclass('public.user_activity') IS NOT NULL THEN
    UPDATE user_activity
    SET actor_type = 'user'
    WHERE actor_type = 'member';
  ELSIF to_regclass('public.member_activity') IS NOT NULL THEN
    UPDATE member_activity
    SET actor_type = 'user'
    WHERE actor_type = 'member';
  END IF;
END $$;
