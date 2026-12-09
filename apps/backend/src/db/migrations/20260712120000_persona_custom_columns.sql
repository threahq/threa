ALTER TABLE personas
    ADD COLUMN IF NOT EXISTS escalation_model TEXT,
    ADD COLUMN IF NOT EXISTS avatar_url TEXT,
    ADD COLUMN IF NOT EXISTS tone_prompt TEXT,
    ADD COLUMN IF NOT EXISTS brevity_prompt TEXT;

CREATE OR REPLACE FUNCTION set_personas_updated_at()
RETURNS TRIGGER AS $$
BEGIN
    NEW.updated_at = NOW();
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_personas_set_updated_at ON personas;

CREATE TRIGGER trg_personas_set_updated_at
BEFORE UPDATE ON personas
FOR EACH ROW
EXECUTE FUNCTION set_personas_updated_at();
