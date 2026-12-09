
CREATE UNIQUE INDEX idx_streams_thread_parent
ON streams (parent_stream_id, parent_message_id)
WHERE parent_message_id IS NOT NULL;
