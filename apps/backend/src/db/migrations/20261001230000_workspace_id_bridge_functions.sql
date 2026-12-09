CREATE OR REPLACE FUNCTION workspace_id_from_stream()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  SELECT s.workspace_id INTO NEW.workspace_id FROM streams s WHERE s.id = NEW.stream_id;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION workspace_id_from_message()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  SELECT m.workspace_id INTO NEW.workspace_id FROM messages m WHERE m.id = NEW.message_id;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION workspace_id_from_agent_session()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  SELECT a.workspace_id INTO NEW.workspace_id FROM agent_sessions a WHERE a.id = NEW.session_id;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION workspace_id_from_user()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  SELECT u.workspace_id INTO NEW.workspace_id FROM users u WHERE u.id = NEW.user_id;
  RETURN NEW;
END;
$$;
