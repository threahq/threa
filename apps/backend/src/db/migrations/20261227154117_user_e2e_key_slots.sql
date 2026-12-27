CREATE TABLE user_e2e_key_slots (
  id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  key_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  wrapped_private BYTEA NOT NULL,
  label TEXT,
  credential_id TEXT,
  prf_salt BYTEA,
  kdf_salt BYTEA,
  kdf_params JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (workspace_id, id),
  CONSTRAINT user_e2e_key_slots_kind_columns_check CHECK (
    (kind = 'passkey' AND credential_id IS NOT NULL AND prf_salt IS NOT NULL AND kdf_salt IS NULL AND kdf_params IS NULL)
    OR (kind = 'passphrase' AND kdf_salt IS NOT NULL AND kdf_params IS NOT NULL AND credential_id IS NULL AND prf_salt IS NULL)
    OR (kind = 'recovery' AND kdf_salt IS NOT NULL AND kdf_params IS NULL AND credential_id IS NULL AND prf_salt IS NULL)
  )
);

CREATE INDEX idx_user_e2e_key_slots_key
  ON user_e2e_key_slots (workspace_id, key_id);

CREATE UNIQUE INDEX uq_user_e2e_key_slots_passphrase
  ON user_e2e_key_slots (workspace_id, key_id)
  WHERE kind = 'passphrase';

CREATE UNIQUE INDEX uq_user_e2e_key_slots_recovery
  ON user_e2e_key_slots (workspace_id, key_id)
  WHERE kind = 'recovery';

CREATE UNIQUE INDEX uq_user_e2e_key_slots_credential
  ON user_e2e_key_slots (workspace_id, key_id, credential_id)
  WHERE kind = 'passkey';

SELECT threa_enable_workspace_rls('user_e2e_key_slots');

INSERT INTO user_e2e_key_slots (id, workspace_id, user_id, key_id, kind, wrapped_private, kdf_salt, kdf_params, created_at)
SELECT
  'e2eslot_' || replace(gen_random_uuid()::text, '-', ''),
  workspace_id,
  user_id,
  key_id,
  'passphrase',
  encrypted_private_bundle,
  kdf_salt,
  kdf_params,
  created_at
FROM user_e2e_keys;

ALTER TABLE user_e2e_keys
  DROP COLUMN encrypted_private_bundle,
  DROP COLUMN kdf_salt,
  DROP COLUMN kdf_params;
