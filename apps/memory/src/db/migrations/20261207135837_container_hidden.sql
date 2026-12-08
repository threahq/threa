-- A hidden container and every stream under it are withheld from all readers and from extraction; set on container
-- refs only. hidden_version is the source's version of the last `container.hidden.set` applied.
ALTER TABLE ingest_refs ADD COLUMN hidden_at TIMESTAMPTZ;
ALTER TABLE ingest_refs ADD COLUMN hidden_version BIGINT NOT NULL DEFAULT 0;
