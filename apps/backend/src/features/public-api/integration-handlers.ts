import type { Request, Response } from "express"
import { WorkspaceIntegrationProviders, type WorkspaceIntegrationProvider } from "@threahq/types"
import { validateRequest } from "@threahq/backend-common"
import { HttpError } from "../../lib/errors"
import type { WorkspaceIntegrationService } from "../workspace-integrations"
import { integrationIdParamSchema, integrationProviderParamSchema } from "./schemas"
import { requireActingUser } from "./principal"
import type { ApprovalGate } from "./approval"

interface Dependencies {
  workspaceIntegrationService: WorkspaceIntegrationService
  approvalGate: ApprovalGate
}

export function createIntegrationPublicApiHandlers({
  workspaceIntegrationService: service,
  approvalGate,
}: Dependencies) {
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

  async function resolveIntegration(req: Request) {
    const { integrationId } = validateRequest(integrationIdParamSchema, req.params)
    const summary = await service.findIntegrationSummary(req.workspaceId!, integrationId)
    if (!summary) throw new HttpError("Integration not found", { status: 404, code: "NOT_FOUND" })
    return { integrationId, ...summary }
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
      const workspaceId = req.workspaceId!
      const userId = requireActingUser(req, "start an integration install").id
      const installUrl =
        provider === WorkspaceIntegrationProviders.GITHUB
          ? service.getGithubConnectUrl(workspaceId, userId)
          : service.getLinearConnectUrl(workspaceId, userId)
      res.json({ data: { installUrl } })
    },

    async syncIntegration(req: Request, res: Response) {
      const { integrationId, provider } = await resolveIntegration(req)
      if (provider !== WorkspaceIntegrationProviders.GITHUB) {
        throw new HttpError(`${provider} integrations have nothing to sync`, {
          status: 400,
          code: "INTEGRATION_SYNC_UNSUPPORTED",
        })
      }
      res.json({ data: await service.syncGithubRepositories(req.workspaceId!, integrationId) })
    },

    async deleteIntegration(req: Request, res: Response) {
      const { integrationId, provider, accountName, repositories } = await resolveIntegration(req)
      const consumeApproval = await approvalGate.requireApproval(req, "deleteIntegration", async () => ({
        kind: "disconnectIntegration",
        provider,
        accountName,
        repositories,
      }))
      const workspaceId = req.workspaceId!
      if (provider === WorkspaceIntegrationProviders.GITHUB) {
        await service.disconnectGithubInstallation(workspaceId, integrationId, consumeApproval)
      } else {
        await service.disconnectLinearIntegration(workspaceId, consumeApproval)
      }
      res.status(204).end()
    },
  }
}
