
DROP INDEX idx_cron_schedules_queue_workspace;

ALTER TABLE cron_schedules
  ADD CONSTRAINT cron_schedules_queue_workspace_key
  UNIQUE (queue_name, workspace_id);
