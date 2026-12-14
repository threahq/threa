import { v1 } from "./v1"
import type { GitHubWorkspaceIntegration, LinearWorkspaceIntegration } from "@threahq/types"

export interface GitHubIntegrationResponse {
  configured: boolean
  integrations: GitHubWorkspaceIntegration[]
}

export interface LinearIntegrationResponse {
  configured: boolean
  integration: LinearWorkspaceIntegration | null
}

export type IntegrationProvider = "github" | "linear"

export const integrationKeys = {
  all: ["workspace-integrations"] as const,
  provider: (workspaceId: string, provider: IntegrationProvider) =>
    [...integrationKeys.all, workspaceId, provider] as const,
}

export const integrationsApi = {
  async getGithub(workspaceId: string): Promise<GitHubIntegrationResponse> {
    const { configured, integrations } = await v1.get<GitHubIntegrationResponse>(workspaceId, "/integrations/github")
    return { configured, integrations }
  },

  async getLinear(workspaceId: string): Promise<LinearIntegrationResponse> {
    const { configured, integration } = await v1.get<LinearIntegrationResponse>(workspaceId, "/integrations/linear")
    return { configured, integration }
  },

  async getInstallUrl(workspaceId: string, provider: IntegrationProvider): Promise<string> {
    const { installUrl } = await v1.post<{ installUrl: string }>(workspaceId, `/integrations/${provider}/install-url`)
    return installUrl
  },

  async syncGithub(workspaceId: string, integrationId: string): Promise<GitHubWorkspaceIntegration> {
    return v1.post<GitHubWorkspaceIntegration>(workspaceId, `/integrations/installations/${integrationId}/sync`)
  },

  async disconnect(workspaceId: string, integrationId: string): Promise<void> {
    await v1.delete(workspaceId, `/integrations/installations/${integrationId}`)
  },
}
