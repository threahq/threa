
CREATE TABLE ai_usage_records (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  user_id TEXT,
  session_id TEXT,
  function_id TEXT NOT NULL,
  model TEXT NOT NULL,
  provider TEXT NOT NULL,
  prompt_tokens INTEGER NOT NULL DEFAULT 0,
  completion_tokens INTEGER NOT NULL DEFAULT 0,
  total_tokens INTEGER NOT NULL,
  cost_usd NUMERIC(12, 8) NOT NULL,
  metadata JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_ai_usage_workspace_created ON ai_usage_records(workspace_id, created_at DESC);
CREATE INDEX idx_ai_usage_user_created ON ai_usage_records(user_id, created_at DESC) WHERE user_id IS NOT NULL;
CREATE INDEX idx_ai_usage_function ON ai_usage_records(function_id, created_at DESC);
CREATE INDEX idx_ai_usage_model ON ai_usage_records(model, created_at DESC);

CREATE TABLE ai_budgets (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL UNIQUE,
  monthly_budget_usd NUMERIC(10, 2) NOT NULL DEFAULT 50.00,
  alert_threshold_50 BOOLEAN NOT NULL DEFAULT true,
  alert_threshold_80 BOOLEAN NOT NULL DEFAULT true,
  alert_threshold_100 BOOLEAN NOT NULL DEFAULT true,
  degradation_enabled BOOLEAN NOT NULL DEFAULT true,
  hard_limit_enabled BOOLEAN NOT NULL DEFAULT false,
  hard_limit_percent INTEGER NOT NULL DEFAULT 150,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE ai_user_quotas (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  monthly_quota_usd NUMERIC(10, 2),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(workspace_id, user_id)
);

CREATE TABLE ai_alerts (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  user_id TEXT,
  alert_type TEXT NOT NULL,
  threshold_percent INTEGER NOT NULL,
  period_start DATE NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX idx_ai_alerts_unique ON ai_alerts(workspace_id, COALESCE(user_id, ''), alert_type, period_start);

CREATE INDEX idx_ai_alerts_workspace_period ON ai_alerts(workspace_id, period_start);
