ALTER TABLE e2e_streams
  ADD COLUMN name_ciphertext BYTEA,
  ADD COLUMN name_envelope JSONB;
