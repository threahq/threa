import type { NextFunction, Request, RequestHandler, Response } from "express"
import { permissionsForRole, type WorkspacePermissionSlug } from "@threahq/types"
import { HttpError } from "../lib/errors"

const unauthenticated = () => new HttpError("Not authenticated", { status: 401, code: "UNAUTHENTICATED" })
const insufficient = () => new HttpError("Insufficient permissions", { status: 403, code: "FORBIDDEN" })

export function sessionHasPermission(req: Request, slug: WorkspacePermissionSlug): boolean {
  const claim = req.authUser?.permissions
  if (claim != null) return claim.includes(slug)
  return req.user != null && (permissionsForRole(req.user.role) as readonly string[]).includes(slug)
}

export function createRequireWorkspacePermission() {
  return function requireWorkspacePermission(slug: WorkspacePermissionSlug): RequestHandler {
    return function handler(req: Request, _res: Response, next: NextFunction): void {
      if (req.authUser) {
        if (sessionHasPermission(req, slug)) next()
        else next(insufficient())
        return
      }

      if (req.userApiKey) {
        if (req.userApiKey.scopes.has(slug)) {
          next()
          return
        }
        next(insufficient())
        return
      }

      if (req.botApiKey) {
        if (req.botApiKey.scopes.has(slug)) {
          next()
          return
        }
        next(insufficient())
        return
      }

      next(req.authUser ? insufficient() : unauthenticated())
    }
  }
}
