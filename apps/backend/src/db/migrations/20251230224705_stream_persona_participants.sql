
CREATE TABLE stream_persona_participants (
    stream_id TEXT NOT NULL,
    persona_id TEXT NOT NULL,
    first_participated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (stream_id, persona_id)
);

CREATE INDEX idx_stream_persona_participants_persona ON stream_persona_participants (persona_id);

CREATE INDEX idx_stream_persona_participants_stream ON stream_persona_participants (stream_id);
