import type { Request, Response } from "express"
import { validateRequest } from "@threahq/backend-common"
import type { WorkspacePermissionSlug } from "@threahq/types"
import type { ApproveAdminKey, UserApiKeyRow, UserApiKeyService } from "../user-api-keys"
import type { ClaimedUser } from "../workspaces"
import { createApiKeySchema, updateApiKeySchema } from "./api-key-schemas"
import { keyIdParamSchema } from "./schemas"
import { requireActingUser } from "./principal"
import { markdownLiteral, type ApprovalGate } from "./approval"
import type { ApiVersion } from "./versions"
import type { OperationId } from "./routes"

interface Dependencies {
  userApiKeyService: UserApiKeyService
  approvalGate: ApprovalGate
}

function toWireUserApiKey(row: UserApiKeyRow) {
  return {
    id: row.id,
    name: row.name,
    keyPrefix: row.keyPrefix,
    scopes: row.scopes as WorkspacePermissionSlug[],
    apiVersion: row.apiVersion,
    lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
    expiresAt: row.expiresAt?.toISOString() ?? null,
    revokedAt: row.revokedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    createdByKeyId: row.createdByKeyId,
  }
}

function requireKeyOwner(req: Request): ClaimedUser {
  return requireActingUser(req, "manage personal API keys")
}

export function createUserApiKeyPublicApiHandlers({ userApiKeyService, approvalGate }: Dependencies) {
  function approveAdminKey(
    req: Request,
    operationId: OperationId,
    describeAction: (addedAdminScopes: string, quotedKeyName: string) => string
  ): ApproveAdminKey {
    return (request) =>
      approvalGate.requireApproval(
        req,
        operationId,
        describeAction(request.addedScopes.join(", "), `"${markdownLiteral(request.name)}"`)
      )
  }

  return {
    async listUserApiKeys(req: Request, res: Response) {
      const keys = await userApiKeyService.listKeys(req.workspaceId!, requireKeyOwner(req).id)
      res.json({ data: keys.map(toWireUserApiKey) })
    },

    async createUserApiKey(req: Request, res: Response) {
      const owner = requireKeyOwner(req)
      const data = validateRequest(createApiKeySchema, req.body)
      const scopes = data.scopes as WorkspacePermissionSlug[]
      const { row, value } = await userApiKeyService.createKey(
        {
          workspaceId: req.workspaceId!,
          userId: owner.id,
          name: data.name,
          scopes,
          expiresAt: data.expiresAt ? new Date(data.expiresAt) : null,
          apiVersion: data.apiVersion,
          callingKey: req.userApiKey ?? null,
          sessionPermissions: req.sessionPermissions ?? null,
        },
        approveAdminKey(
          req,
          "createUserApiKey",
          (added, keyName) => `create an API key ${keyName} with admin scopes ${added}`
        )
      )
      res.status(201).json({ data: { key: toWireUserApiKey(row), value } })
    },

    async updateUserApiKey(req: Request, res: Response) {
      const owner = requireKeyOwner(req)
      const { keyId } = validateRequest(keyIdParamSchema, req.params)
      const data = validateRequest(updateApiKeySchema, req.body)
      const row = await userApiKeyService.updateKey(
        {
          workspaceId: req.workspaceId!,
          userId: owner.id,
          keyId,
          scopes: data.scopes as WorkspacePermissionSlug[] | undefined,
          apiVersion: data.apiVersion as ApiVersion | null | undefined,
          callingKey: req.userApiKey ?? null,
          sessionPermissions: req.sessionPermissions ?? null,
        },
        approveAdminKey(
          req,
          "updateUserApiKey",
          (added, keyName) => `give the API key ${keyName} admin scopes ${added}`
        )
      )
      res.json({ data: toWireUserApiKey(row) })
    },

    async revokeUserApiKey(req: Request, res: Response) {
      const owner = requireKeyOwner(req)
      const { keyId } = validateRequest(keyIdParamSchema, req.params)
      await userApiKeyService.revokeKey(req.workspaceId!, owner.id, keyId, req.userApiKey ?? null)
      res.status(204).end()
    },
  }
}
