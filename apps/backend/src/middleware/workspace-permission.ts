import type { NextFunction, Request, RequestHandler, Response } from "express"
import type { WorkspacePermissionSlug } from "@threahq/types"
import { HttpError } from "../lib/errors"

const insufficient = () => new HttpError("Insufficient permissions", { status: 403, code: "FORBIDDEN" })

export function principalScopes(req: Request): ReadonlySet<string> | undefined {
  return req.sessionPermissions ?? req.userApiKey?.scopes ?? req.botApiKey?.scopes ?? req.sandboxSession?.scopes
}

export function principalHasPermission(req: Request, slug: WorkspacePermissionSlug): boolean {
  return principalScopes(req)?.has(slug) ?? false
}

export function createRequireWorkspacePermission() {
  return function requireWorkspacePermission(slug: WorkspacePermissionSlug): RequestHandler {
    return function handler(req: Request, _res: Response, next: NextFunction): void {
      next(principalHasPermission(req, slug) ? undefined : insufficient())
    }
  }
}
