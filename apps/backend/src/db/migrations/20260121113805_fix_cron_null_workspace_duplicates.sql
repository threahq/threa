
ALTER TABLE cron_schedules
  DROP CONSTRAINT cron_schedules_queue_workspace_key;

ALTER TABLE cron_schedules
  ADD CONSTRAINT cron_schedules_queue_workspace_key
  UNIQUE NULLS NOT DISTINCT (queue_name, workspace_id);
