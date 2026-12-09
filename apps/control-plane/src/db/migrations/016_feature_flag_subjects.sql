
ALTER TABLE feature_flag_overrides
    ADD COLUMN subject_type TEXT,
    ADD COLUMN subject_id TEXT;

UPDATE feature_flag_overrides
    SET subject_type = 'user', subject_id = workos_user_id;

ALTER TABLE feature_flag_overrides
    ALTER COLUMN subject_type SET NOT NULL,
    ALTER COLUMN subject_id SET NOT NULL;

ALTER TABLE feature_flag_overrides
    DROP CONSTRAINT feature_flag_overrides_pkey,
    ADD PRIMARY KEY (workspace_id, subject_type, subject_id, flag_key),
    DROP COLUMN workos_user_id;
