import type { LinearClient } from "../../../workspace-integrations"

export interface LinearToolDeps {
  workspaceId: string
  getClient: () => Promise<LinearClient | null>
}
