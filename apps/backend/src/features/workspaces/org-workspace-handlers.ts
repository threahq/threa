import type { Request, Response } from "express"
import { orgWorkspaceClaimSchema, orgWorkspaceEnsureSchema } from "@threahq/types"
import { validateRequest } from "@threahq/backend-common"
import type { WorkspaceService } from "./service"

interface Dependencies {
  workspaceService: WorkspaceService
}

export function createOrgWorkspaceHandlers({ workspaceService }: Dependencies) {
  return {
    async ensure(req: Request, res: Response) {
      const params = validateRequest(orgWorkspaceEnsureSchema, req.body)
      await workspaceService.ensureOrgWorkspaceFromControlPlane(params)
      res.status(200).json({ workspaceId: params.workspaceId })
    },

    async claim(req: Request, res: Response) {
      const params = validateRequest(orgWorkspaceClaimSchema, req.body)
      await workspaceService.claimOrgWorkspaceFromControlPlane(params)
      res.status(200).json({ workspaceId: params.workspaceId })
    },
  }
}
