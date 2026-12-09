
ALTER TABLE messages ADD COLUMN client_message_id TEXT;

CREATE UNIQUE INDEX messages_stream_id_client_message_id_unique
  ON messages (stream_id, client_message_id)
  WHERE client_message_id IS NOT NULL;
