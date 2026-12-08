import type { NextFunction, Request, RequestHandler, Response } from "express"
import { HttpError } from "@threahq/backend-common"
import { INTEGRATION_KEY_PREFIX, type KeyService, type Principal } from "./key-service"

declare global {
  namespace Express {
    interface Request {
      principal?: Principal
    }
  }
}

const BEARER = "Bearer "

/**
 * A personal key admits `user` routes, an integration key `integration` routes. A route's `:workspaceId`, when it
 * has one, must be the key's workspace.
 */
export function createRequirePrincipal(keys: KeyService) {
  return function requirePrincipal(kind: Principal["kind"]): RequestHandler {
    return async (req: Request, _res: Response, next: NextFunction) => {
      const header = req.headers.authorization
      if (!header?.startsWith(BEARER)) {
        throw new HttpError("Missing bearer token", { status: 401, code: "UNAUTHORIZED" })
      }
      const value = header.slice(BEARER.length).trim()
      const principal = value.startsWith(INTEGRATION_KEY_PREFIX)
        ? await keys.validateIntegrationKey(value)
        : await keys.validatePersonalKey(value)
      if (!principal) throw new HttpError("Invalid key", { status: 401, code: "UNAUTHORIZED" })
      if (principal.kind !== kind) {
        throw new HttpError("Wrong key kind for this route", { status: 403, code: "FORBIDDEN" })
      }
      const pathWorkspaceId = req.params.workspaceId
      if (pathWorkspaceId !== undefined && pathWorkspaceId !== principal.workspaceId) {
        throw new HttpError("Key belongs to another workspace", { status: 403, code: "FORBIDDEN" })
      }
      req.principal = principal
      next()
    }
  }
}

export function principalOf<K extends Principal["kind"]>(req: Request, kind: K): Extract<Principal, { kind: K }> {
  const principal = req.principal
  if (principal?.kind !== kind) throw new Error(`Route reached without a ${kind} principal`)
  return principal as Extract<Principal, { kind: K }>
}
