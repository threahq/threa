import { sql } from "../../db"
import { registerBackfill, type BackfillContext } from "@threahq/backend-common"
import { WorkspaceIntegrationProviders, WorkspaceIntegrationStatuses } from "@threahq/types"
import type { WorkspaceIntegrationService } from "./service"

export const GITHUB_INSTALLATION_BACKFILL_NAME = "github-installation-routes"

type GithubInstallationChunk = Record<string, never>

export function registerGithubInstallationBackfill(deps: {
  workspaceIntegrationService: WorkspaceIntegrationService
}): void {
  const { workspaceIntegrationService } = deps

  async function plan(ctx: BackfillContext, workspaceId: string): Promise<GithubInstallationChunk[]> {
    const result = await ctx.pool.query<{ exists: boolean }>(
      sql`
        SELECT EXISTS (
          SELECT 1 FROM workspace_integrations
          WHERE workspace_id = ${workspaceId}
            AND provider = ${WorkspaceIntegrationProviders.GITHUB}
            AND status = ${WorkspaceIntegrationStatuses.ACTIVE}
        ) AS exists
      `
    )
    return result.rows[0]?.exists ? [{}] : []
  }

  async function processChunk(_ctx: BackfillContext, workspaceId: string): Promise<{ processed: number }> {
    return workspaceIntegrationService.backfillGithubRoute(workspaceId)
  }

  registerBackfill<GithubInstallationChunk>({
    name: GITHUB_INSTALLATION_BACKFILL_NAME,
    plan,
    processChunk,
  })
}
