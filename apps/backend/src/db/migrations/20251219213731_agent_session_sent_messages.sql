
ALTER TABLE agent_sessions
    ADD COLUMN sent_message_ids TEXT[] DEFAULT '{}';
