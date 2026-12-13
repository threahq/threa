import type { Request } from "express"
import { HttpError } from "../../lib/errors"
import type { ClaimedUser } from "../workspaces"
import type { StreamWritePrincipal } from "../streams"

export function actingUser(req: Request): ClaimedUser | null {
  return req.userApiKey || req.sessionPermissions ? req.user! : null
}

export function requireActingUser(req: Request, action: string): ClaimedUser {
  const user = actingUser(req)
  if (!user) throw new HttpError(`Only a user API key can ${action}`, { status: 403, code: "USER_KEY_REQUIRED" })
  return user
}

export function apiKeyPrincipal(req: Request): StreamWritePrincipal {
  const user = actingUser(req)
  if (user) return { kind: "user", userId: user.id }
  if (req.botApiKey) return { kind: "bot", botId: req.botApiKey.botId }
  throw new HttpError("No API key context", { status: 401, code: "UNAUTHORIZED" })
}
