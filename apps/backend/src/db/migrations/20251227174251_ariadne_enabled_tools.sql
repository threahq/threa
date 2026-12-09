UPDATE personas
SET enabled_tools = ARRAY['send_message', 'web_search', 'read_url']
WHERE id = 'persona_system_ariadne';
