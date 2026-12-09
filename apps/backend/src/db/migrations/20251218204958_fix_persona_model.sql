
ALTER TABLE personas
ALTER COLUMN model SET DEFAULT 'openrouter:anthropic/claude-haiku-4.5';

UPDATE personas
SET model = 'openrouter:anthropic/claude-haiku-4.5'
WHERE id = 'persona_system_ariadne';
