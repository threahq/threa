-- Memory's switch for the conversation as memory last reported it: an off conversation's history is not read.
ALTER TABLE slack_channels ADD COLUMN memory_off BOOLEAN NOT NULL DEFAULT false;
