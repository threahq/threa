ALTER TABLE messages DROP COLUMN IF EXISTS is_authored_boundary;
ALTER TABLE messages ADD COLUMN conversation_intent TEXT;
