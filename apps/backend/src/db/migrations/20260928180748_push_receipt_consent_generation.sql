CREATE SEQUENCE IF NOT EXISTS user_preference_override_generation_seq;

ALTER TABLE user_preference_overrides
  ADD COLUMN IF NOT EXISTS value_generation BIGINT NOT NULL DEFAULT nextval('user_preference_override_generation_seq');

CREATE OR REPLACE FUNCTION advance_user_preference_override_generation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND (OLD.user_id, OLD.key, OLD.value) IS NOT DISTINCT FROM (NEW.user_id, NEW.key, NEW.value) THEN
    NEW.value_generation := OLD.value_generation;
  ELSE
    NEW.value_generation := nextval('user_preference_override_generation_seq');
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS advance_user_preference_override_generation ON user_preference_overrides;
CREATE TRIGGER advance_user_preference_override_generation
BEFORE INSERT OR UPDATE ON user_preference_overrides
FOR EACH ROW
EXECUTE FUNCTION advance_user_preference_override_generation();

ALTER TABLE push_receipts ADD COLUMN IF NOT EXISTS consent_generation BIGINT;
