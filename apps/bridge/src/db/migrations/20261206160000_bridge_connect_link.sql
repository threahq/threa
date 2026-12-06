-- A `/slack/connect` sign-in carries memory's link token through the Slack round trip on its state row. Unlike the
-- state it is stored as given, because the callback must present it to memory; consuming the state clears it.
ALTER TABLE slack_oauth_states ADD COLUMN link_token TEXT;
