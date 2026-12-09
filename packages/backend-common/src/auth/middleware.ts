import type { Request, Response, NextFunction } from "express"
import { ACCOUNT_ASSERTION_HEADER, AuthErrorCodes } from "@threahq/types"
import type { AuthService } from "./auth-service"
import { pickSealed } from "./auth-service"
import type { SessionCookies } from "../cookies"

interface AuthenticatedUser {
  id: string
  email: string
  firstName: string | null
  lastName: string | null
  emailVerified: boolean
  permissions: string[] | null
}

declare global {
  namespace Express {
    interface Request {
      workosUserId?: string
      authUser?: AuthenticatedUser
      sealedSession?: string
    }
  }
}

interface Dependencies {
  authService: AuthService
  sessionCookies: SessionCookies
}

export function createAuthMiddleware({ authService, sessionCookies }: Dependencies) {
  return async function authMiddleware(req: Request, res: Response, next: NextFunction) {
    const session = sessionCookies.read(req.cookies)

    if (!session) {
      return res.status(401).json({ error: "Not authenticated" })
    }

    const result = await authService.authenticateSession(session)

    if (!result.success || !result.user) {
      if (result.terminal) sessionCookies.clear(res)
      return res.status(401).json({ error: "Session expired" })
    }

    if (result.refreshed && result.sealedSession) {
      sessionCookies.set(res, result.sealedSession)
    }

    const asserted = req.headers[ACCOUNT_ASSERTION_HEADER.toLowerCase()]
    if (asserted !== undefined) {
      const claim = typeof asserted === "string" ? asserted.trim() : ""
      if (!claim) {
        return res.status(400).json({
          error: "Malformed account assertion",
          code: AuthErrorCodes.INVALID_ACCOUNT_ASSERTION,
        })
      }
      if (claim !== result.user.id) {
        return res.status(409).json({
          error: "This browser is signed in as a different account",
          code: AuthErrorCodes.ACCOUNT_MISMATCH,
        })
      }
    }

    req.workosUserId = result.user.id
    req.authUser = result.user
    req.sealedSession = pickSealed(result, session)
    next()
  }
}
