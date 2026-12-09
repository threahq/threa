
ALTER TABLE invitation_shadows
  ADD COLUMN role_slug TEXT NOT NULL DEFAULT 'member';
