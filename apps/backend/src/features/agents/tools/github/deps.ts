import type { GitHubClient } from "../../../workspace-integrations"

export interface GitHubToolDeps {
  workspaceId: string
  getClient: (owner?: string) => Promise<GitHubClient | null>
}
