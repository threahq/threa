
ALTER TABLE personas
ALTER COLUMN model SET DEFAULT 'openrouter:anthropic/claude-sonnet-4.6';

UPDATE personas
SET model = 'openrouter:anthropic/claude-sonnet-4.6'
WHERE id = 'persona_system_ariadne';
