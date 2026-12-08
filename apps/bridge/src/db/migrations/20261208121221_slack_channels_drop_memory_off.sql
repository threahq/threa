-- Memory owns each conversation's switch: the reconciler reads memory's off list every pass, and the event path lets
-- memory refuse a message with container_off, so the bridge keeps no copy of it.
ALTER TABLE slack_channels DROP COLUMN memory_off;
