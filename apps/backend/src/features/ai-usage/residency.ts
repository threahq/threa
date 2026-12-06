import type { Pool } from "pg"
import type { AIResidencyPolicy } from "@threahq/agent-runtime"
import { AIBudgetRepository, DEFAULT_AI_BUDGET_CONFIG } from "./budget-repository"

export class WorkspaceAIResidencyPolicy implements AIResidencyPolicy {
  private readonly pool: Pool

  constructor({ pool }: { pool: Pool }) {
    this.pool = pool
  }

  async isPinned(workspaceId: string): Promise<boolean> {
    const budget = await AIBudgetRepository.findByWorkspace(this.pool, workspaceId)
    return budget?.aiResidencyPinned ?? DEFAULT_AI_BUDGET_CONFIG.aiResidencyPinned
  }
}
