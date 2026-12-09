
ALTER TABLE ai_budgets
  ADD COLUMN ai_disabled BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN operator_ceiling_usd NUMERIC(10, 2) NOT NULL DEFAULT 100.00,
  ADD COLUMN operator_ai_disabled BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN default_user_agent_allowance_usd NUMERIC(10, 2);

ALTER TABLE ai_user_quotas
  ADD COLUMN agent_allowance_usd NUMERIC(10, 2),
  ADD COLUMN ai_disabled BOOLEAN NOT NULL DEFAULT false;

