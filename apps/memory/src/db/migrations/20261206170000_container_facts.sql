-- A container's kind and whether it is shared outside the source's organization, as the source last reported them.
-- Record streams collapse dm and group_dm into one type, so the kind is kept here.
ALTER TABLE ingest_refs ADD COLUMN external BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE ingest_refs ADD COLUMN container_kind TEXT;

UPDATE ingest_refs r
SET container_kind = s.type
FROM streams s
WHERE r.kind = 'container' AND s.workspace_id = r.workspace_id AND s.id = r.record_id;
