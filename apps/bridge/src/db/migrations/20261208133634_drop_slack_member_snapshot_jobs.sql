-- The bridge no longer handles slack.member-snapshots, and a queue with no handler is never leased, so its jobs
-- would wait forever and count as backlog in the queue depth sampler.
DELETE FROM queue_messages WHERE queue_name = 'slack.member-snapshots';
