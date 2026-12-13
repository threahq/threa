import type { NextFunction, Request, RequestHandler, Response } from "express"
import { sessionPermissions, type WorkspacePermissionSlug } from "@threahq/types"
import { HttpError } from "../lib/errors"

const insufficient = () => new HttpError("Insufficient permissions", { status: 403, code: "FORBIDDEN" })

export function principalHasPermission(req: Request, slug: WorkspacePermissionSlug): boolean {
  if (req.authUser) {
    const { permissions } = req.authUser
    if (req.user) return sessionPermissions(permissions, req.user.role).includes(slug)
    return permissions?.includes(slug) ?? false
  }
  const scopes = req.userApiKey?.scopes ?? req.botApiKey?.scopes ?? req.sandboxSession?.scopes
  return scopes?.has(slug) ?? false
}

export function createRequireWorkspacePermission() {
  return function requireWorkspacePermission(slug: WorkspacePermissionSlug): RequestHandler {
    return function handler(req: Request, _res: Response, next: NextFunction): void {
      next(principalHasPermission(req, slug) ? undefined : insufficient())
    }
  }
}
