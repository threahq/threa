import type { NextFunction, Request, RequestHandler, Response } from "express"
import type { Pool } from "pg"
import { HttpError, findMissingScope } from "@threahq/backend-common"
import type { WorkspacePermissionSlug } from "@threahq/types"
import { BOT_KEY_PREFIX, THREA_CLIENT_HEADER, THREA_WEB_CLIENT } from "@threahq/types"
import { principalScopes } from "./workspace-permission"
import { UserRepository, isClaimedUser } from "../features/workspaces"
import type { WorkspaceAuthzService } from "../features/workspace-authz"
import type { UserApiKeyService, ValidatedUserApiKey } from "../features/user-api-keys"
import type { BotApiKeyService, ValidatedBotApiKey, OperationId } from "../features/public-api"
import { SANDBOX_TOKEN_PREFIX, type SandboxSession, type SandboxSessionTokenService } from "../features/sandboxes"

declare global {
  namespace Express {
    interface Request {
      userApiKey?: ValidatedUserApiKey
      botApiKey?: ValidatedBotApiKey
      sandboxSession?: SandboxSession & { scopes: ReadonlySet<string> }
    }
  }
}

interface PublicApiAuthDeps {
  userApiKeyService: UserApiKeyService
  botApiKeyService: BotApiKeyService
  sandboxSessionTokenService: SandboxSessionTokenService
  workspaceAuthzService: WorkspaceAuthzService
  pool: Pool
  /** The cookie routes' session auth then workspace-user resolution, run in order for a web-client call. */
  browserSession: readonly RequestHandler[]
}

export function isWebClientSessionRequest(req: Request): boolean {
  return req.headers.authorization === undefined && req.headers[THREA_CLIENT_HEADER.toLowerCase()] === THREA_WEB_CLIENT
}

/** Resolves true when the step passed the request on; false when it answered the request itself. */
function runStep(step: RequestHandler, req: Request, res: Response): Promise<boolean> {
  return new Promise((resolve, reject) => {
    let settled = false
    const next = (err?: unknown) => {
      settled = true
      if (err) reject(err)
      else resolve(true)
    }
    Promise.resolve(step(req, res, next)).then(() => {
      if (!settled) resolve(false)
    }, reject)
  })
}

export function createPublicApiAuthMiddleware({
  userApiKeyService,
  botApiKeyService,
  sandboxSessionTokenService,
  workspaceAuthzService,
  pool,
  browserSession,
}: PublicApiAuthDeps) {
  return async function publicApiAuth(req: Request, res: Response, next: NextFunction): Promise<void> {
    if (isWebClientSessionRequest(req)) {
      for (const step of browserSession) {
        if (!(await runStep(step, req, res))) return
      }
      next()
      return
    }

    const authHeader = req.headers.authorization
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      next(new HttpError("Missing or invalid Authorization header", { status: 401, code: "UNAUTHORIZED" }))
      return
    }

    const token = authHeader.slice(7)
    const workspaceId = req.params.workspaceId
    if (!workspaceId) {
      next(new HttpError("Missing workspaceId", { status: 400, code: "BAD_REQUEST" }))
      return
    }

    if (token.startsWith("threa_uk_")) {
      const validated = await userApiKeyService.validateKey(token)
      if (!validated) {
        next(new HttpError("Invalid API key", { status: 401, code: "UNAUTHORIZED" }))
        return
      }

      if (validated.workspaceId !== workspaceId) {
        next(new HttpError("API key does not have access to this workspace", { status: 403, code: "FORBIDDEN" }))
        return
      }

      const user = await UserRepository.findById(pool, workspaceId, validated.userId)
      if (!user || !isClaimedUser(user)) {
        next(new HttpError("API key does not have access to this workspace", { status: 403, code: "FORBIDDEN" }))
        return
      }

      const owner = await workspaceAuthzService.resolveMembershipPermissions(workspaceId, user.workosUserId)
      if (owner.status !== "active") {
        next(
          new HttpError("API key owner is no longer an active workspace member", {
            status: 401,
            code: "OWNER_INACTIVE",
          })
        )
        return
      }
      const ownerPermissionSet = new Set<string>(owner.permissions)
      const effectiveScopes = new Set<string>()
      for (const scope of validated.scopes) {
        if (ownerPermissionSet.has(scope)) {
          effectiveScopes.add(scope)
        }
      }

      req.userApiKey = { ...validated, scopes: effectiveScopes }
      req.user = user
      req.workspaceId = workspaceId
      next()
      return
    }

    if (token.startsWith(BOT_KEY_PREFIX)) {
      const validated = await botApiKeyService.validateKey(token)
      if (!validated) {
        next(new HttpError("Invalid API key", { status: 401, code: "UNAUTHORIZED" }))
        return
      }

      if (validated.workspaceId !== workspaceId) {
        next(new HttpError("API key does not have access to this workspace", { status: 403, code: "FORBIDDEN" }))
        return
      }

      req.botApiKey = validated
      req.workspaceId = workspaceId
      next()
      return
    }

    if (token.startsWith(SANDBOX_TOKEN_PREFIX)) {
      const session = await sandboxSessionTokenService.validate(token)
      if (!session) {
        next(new HttpError("Invalid API key", { status: 401, code: "UNAUTHORIZED" }))
        return
      }

      if (session.workspaceId !== workspaceId) {
        next(new HttpError("API key does not have access to this workspace", { status: 403, code: "FORBIDDEN" }))
        return
      }

      const invoker = await UserRepository.findById(pool, workspaceId, session.invokingUserId)
      const invokerMembership =
        invoker && isClaimedUser(invoker)
          ? await workspaceAuthzService.resolveMembershipPermissions(workspaceId, invoker.workosUserId)
          : null
      if (invokerMembership?.status !== "active") {
        next(
          new HttpError("API key owner is no longer an active workspace member", {
            status: 401,
            code: "OWNER_INACTIVE",
          })
        )
        return
      }

      req.sandboxSession = { ...session, scopes: new Set(invokerMembership.permissions) }
      req.workspaceId = workspaceId
      next()
      return
    }

    next(new HttpError("Invalid API key", { status: 401, code: "UNAUTHORIZED" }))
  }
}

const SANDBOX_OPERATIONS: ReadonlySet<OperationId> = new Set<OperationId>([
  "searchMessages",
  "listStreams",
  "getStream",
  "listMessages",
  "searchAttachments",
  "getAttachment",
  "downloadAttachment",
  "uploadAttachment",
])

export function requireSandboxOperation(operationId: OperationId) {
  return function sandboxOperationGuard(req: Request, _res: Response, next: NextFunction): void {
    if (req.sandboxSession && !SANDBOX_OPERATIONS.has(operationId)) {
      next(new HttpError("Not found", { status: 404, code: "NOT_FOUND" }))
      return
    }
    next()
  }
}

export function requireApiKeyScope(...scopes: WorkspacePermissionSlug[]) {
  return function requireScope(req: Request, _res: Response, next: NextFunction): void {
    const granted = principalScopes(req)
    if (!granted) {
      next(new HttpError("No API key context", { status: 401, code: "UNAUTHORIZED" }))
      return
    }

    const missing = findMissingScope(granted, scopes)
    if (missing) {
      next(new HttpError(`Missing required permission: ${missing}`, { status: 404, code: "NOT_FOUND" }))
      return
    }
    next()
  }
}
