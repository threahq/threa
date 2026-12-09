
ALTER TABLE users ADD COLUMN slug TEXT;

WITH base_slugs AS (
    SELECT
        id,
        LOWER(REGEXP_REPLACE(REGEXP_REPLACE(name, '[^a-zA-Z0-9 -]', '', 'g'), '\s+', '-', 'g')) AS base_slug
    FROM users
),
numbered_slugs AS (
    SELECT
        id,
        base_slug,
        ROW_NUMBER() OVER (PARTITION BY base_slug ORDER BY id) AS dup_num
    FROM base_slugs
)
UPDATE users
SET slug = CASE
    WHEN ns.dup_num = 1 THEN ns.base_slug
    ELSE ns.base_slug || '-' || ns.dup_num
END
FROM numbered_slugs ns
WHERE users.id = ns.id;

ALTER TABLE users ALTER COLUMN slug SET NOT NULL;
ALTER TABLE users ADD CONSTRAINT users_slug_unique UNIQUE (slug);

CREATE INDEX idx_users_slug ON users (slug);
