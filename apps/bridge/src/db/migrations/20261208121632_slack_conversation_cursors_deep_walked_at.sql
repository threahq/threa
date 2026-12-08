-- When a walk back over the whole 30-day window last finished for the conversation. One runs every 24 hours, so a reply
-- to a quiet thread or an edit to an older message whose event Slack lost still heals.
ALTER TABLE slack_conversation_cursors ADD COLUMN deep_walked_at TIMESTAMPTZ;
