ALTER TABLE messages ADD COLUMN workspace_id TEXT;

CREATE TRIGGER messages_workspace_id_bridge
BEFORE INSERT ON messages
FOR EACH ROW
WHEN (NEW.workspace_id IS NULL)
EXECUTE FUNCTION workspace_id_from_stream();
