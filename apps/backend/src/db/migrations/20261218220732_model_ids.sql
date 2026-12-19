CREATE FUNCTION pg_temp.threa_model_id(ref TEXT) RETURNS TEXT
LANGUAGE sql IMMUTABLE AS $$
  SELECT regexp_replace(regexp_replace(ref, '^openrouter:', ''), '^(subq|elevenlabs|deepgram):', '\1/')
$$;

CREATE FUNCTION pg_temp.threa_model_ids(refs JSONB) RETURNS JSONB
LANGUAGE sql IMMUTABLE AS $$
  SELECT COALESCE(jsonb_agg(to_jsonb(pg_temp.threa_model_id(ref)) ORDER BY position), '[]'::jsonb)
  FROM jsonb_array_elements_text(refs) WITH ORDINALITY AS item(ref, position)
$$;

UPDATE personas
SET model = pg_temp.threa_model_id(model)
WHERE model <> pg_temp.threa_model_id(model);

UPDATE personas
SET escalation_model = pg_temp.threa_model_id(escalation_model)
WHERE escalation_model <> pg_temp.threa_model_id(escalation_model);

UPDATE subagent_runs
SET model = pg_temp.threa_model_id(model)
WHERE model <> pg_temp.threa_model_id(model);

UPDATE voice_sessions
SET model = pg_temp.threa_model_id(model)
WHERE model <> pg_temp.threa_model_id(model);

UPDATE workspace_setting_overrides
SET value = pg_temp.threa_model_ids(value)
WHERE key = 'subagentModels'
  AND jsonb_typeof(value) = 'array'
  AND value <> pg_temp.threa_model_ids(value);

UPDATE user_preference_overrides
SET value = pg_temp.threa_model_ids(value)
WHERE key = 'subagentModels'
  AND jsonb_typeof(value) = 'array'
  AND value <> pg_temp.threa_model_ids(value);

UPDATE user_preference_overrides
SET value = to_jsonb(pg_temp.threa_model_id(value #>> '{}'))
WHERE key = 'voiceTranscriptionModel'
  AND jsonb_typeof(value) = 'string'
  AND value #>> '{}' <> pg_temp.threa_model_id(value #>> '{}');

UPDATE agent_config_overrides
SET patch = patch || jsonb_strip_nulls(jsonb_build_object(
  'model', pg_temp.threa_model_id(patch ->> 'model'),
  'escalationModel', pg_temp.threa_model_id(patch ->> 'escalationModel')
))
WHERE patch ->> 'model' <> pg_temp.threa_model_id(patch ->> 'model')
   OR patch ->> 'escalationModel' <> pg_temp.threa_model_id(patch ->> 'escalationModel');

UPDATE persona_config_drafts
SET patch = patch || jsonb_strip_nulls(jsonb_build_object(
  'model', pg_temp.threa_model_id(patch ->> 'model'),
  'escalationModel', pg_temp.threa_model_id(patch ->> 'escalationModel')
))
WHERE patch ->> 'model' <> pg_temp.threa_model_id(patch ->> 'model')
   OR patch ->> 'escalationModel' <> pg_temp.threa_model_id(patch ->> 'escalationModel');

UPDATE ai_usage_records
SET model = provider || '/' || model
WHERE provider IN ('subq', 'elevenlabs', 'deepgram')
  AND model NOT LIKE '%/%';

DROP FUNCTION pg_temp.threa_model_ids(JSONB);
DROP FUNCTION pg_temp.threa_model_id(TEXT);
