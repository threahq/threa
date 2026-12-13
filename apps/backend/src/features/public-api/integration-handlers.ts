import type { Request, Response } from "express"
import { WorkspaceIntegrationProviders, type WorkspaceIntegrationProvider } from "@threahq/types"
import { validateRequest } from "@threahq/backend-common"
import { HttpError } from "../../lib/errors"
import type { WorkspaceIntegrationService } from "../workspace-integrations"
import { integrationIdParamSchema, integrationProviderParamSchema } from "./schemas"
import { actingUser } from "./principal"

interface Dependencies {
  workspaceIntegrationService: WorkspaceIntegrationService
}

export function createIntegrationPublicApiHandlers({ workspaceIntegrationService: service }: Dependencies) {
  async function status(workspaceId: string, provider: WorkspaceIntegrationProvider) {
    if (provider === WorkspaceIntegrationProviders.GITHUB) {
      return {
        provider,
        configured: service.isGitHubEnabled(),
        integrations: await service.listGithubInstallations(workspaceId),
      }
    }
    return {
      provider,
      configured: service.isLinearEnabled(),
      integration: await service.getLinearIntegration(workspaceId),
    }
  }

  /** Resolves an id to its provider within the request's workspace; ids from other workspaces are 404 (INV-8). */
  async function resolveProvider(
    req: Request
  ): Promise<{ integrationId: string; provider: WorkspaceIntegrationProvider }> {
    const { integrationId } = validateRequest(integrationIdParamSchema, req.params)
    const provider = await service.findIntegrationProvider(req.workspaceId!, integrationId)
    if (!provider) throw new HttpError("Integration not found", { status: 404, code: "NOT_FOUND" })
    return { integrationId, provider }
  }

  return {
    async listIntegrations(req: Request, res: Response) {
      const workspaceId = req.workspaceId!
      const [github, linear] = await Promise.all([
        service.listGithubInstallations(workspaceId),
        service.getLinearIntegration(workspaceId),
      ])
      res.json({
        data: {
          providers: [
            { provider: WorkspaceIntegrationProviders.GITHUB, configured: service.isGitHubEnabled() },
            { provider: WorkspaceIntegrationProviders.LINEAR, configured: service.isLinearEnabled() },
          ],
          installations: [...github, ...(linear ? [linear] : [])],
        },
      })
    },

    async getIntegration(req: Request, res: Response) {
      const { provider } = validateRequest(integrationProviderParamSchema, req.params)
      res.json({ data: await status(req.workspaceId!, provider) })
    },

    async createIntegrationInstallUrl(req: Request, res: Response) {
      const { provider } = validateRequest(integrationProviderParamSchema, req.params)
      // The install state binds the user who must finish consent in a browser; a bot has no such user.
      const user = actingUser(req)
      if (!user) {
        throw new HttpError("Only a user API key can start an integration install", {
          status: 403,
          code: "USER_KEY_REQUIRED",
        })
      }
      const workspaceId = req.workspaceId!
      const userId = user.id
      const installUrl =
        provider === WorkspaceIntegrationProviders.GITHUB
          ? service.getGithubConnectUrl(workspaceId, userId)
          : service.getLinearConnectUrl(workspaceId, userId)
      res.json({ data: { installUrl } })
    },

    async syncIntegration(req: Request, res: Response) {
      const { integrationId, provider } = await resolveProvider(req)
      if (provider !== WorkspaceIntegrationProviders.GITHUB) {
        throw new HttpError(`${provider} integrations have nothing to sync`, {
          status: 400,
          code: "INTEGRATION_SYNC_UNSUPPORTED",
        })
      }
      res.json({ data: await service.syncGithubRepositories(req.workspaceId!, integrationId) })
    },

    async deleteIntegration(req: Request, res: Response) {
      const { integrationId, provider } = await resolveProvider(req)
      const workspaceId = req.workspaceId!
      if (provider === WorkspaceIntegrationProviders.GITHUB) {
        await service.disconnectGithubInstallation(workspaceId, integrationId)
      } else {
        await service.disconnectLinearIntegration(workspaceId)
      }
      res.status(204).end()
    },
  }
}
