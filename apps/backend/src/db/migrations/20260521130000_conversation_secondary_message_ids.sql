
ALTER TABLE conversations
    ADD COLUMN secondary_message_ids TEXT[] NOT NULL DEFAULT '{}';

CREATE INDEX idx_conversations_secondary_messages
    ON conversations USING GIN (secondary_message_ids);
