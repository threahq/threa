ALTER TABLE stream_events ADD COLUMN workspace_id TEXT;

CREATE TRIGGER stream_events_workspace_id_bridge
BEFORE INSERT ON stream_events
FOR EACH ROW
WHEN (NEW.workspace_id IS NULL)
EXECUTE FUNCTION workspace_id_from_stream();
