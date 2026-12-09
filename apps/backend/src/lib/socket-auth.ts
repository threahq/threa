import type { Socket } from "socket.io"
import type { ExtendedError } from "socket.io"
import { ACCOUNT_ASSERTION_SOCKET_FIELD, AuthErrorCodes } from "@threahq/types"
import { parseCookies } from "@threahq/backend-common"
import type { AuthService, SessionCookies } from "@threahq/backend-common"
import { logger } from "./logger"

interface Dependencies {
  authService: AuthService
  sessionCookies: SessionCookies
}

export function createSocketAuthMiddleware({ authService, sessionCookies }: Dependencies) {
  return async (socket: Socket, next: (err?: ExtendedError) => void): Promise<void> => {
    const cookies = parseCookies(socket.handshake.headers.cookie || "")
    const session = sessionCookies.read(cookies)
    if (!session) return next(new Error("No session cookie"))

    try {
      const result = await authService.authenticateSession(session)
      if (!result.success || !result.user) return next(new Error("Authentication failed"))
      const asserted = socket.handshake.auth?.[ACCOUNT_ASSERTION_SOCKET_FIELD]
      if (asserted !== undefined && asserted !== null) {
        const claim = typeof asserted === "string" ? asserted.trim() : ""
        if (!claim) return next(new Error("Malformed account assertion"))
        if (claim !== result.user.id) {
          const error: ExtendedError = new Error("This browser is signed in as a different account")
          error.data = { code: AuthErrorCodes.ACCOUNT_MISMATCH }
          return next(error)
        }
      }
      socket.data.workosUserId = result.user.id
      next()
    } catch (err) {
      logger.error({ err }, "Socket authentication failed")
      next(new Error("Authentication failed"))
    }
  }
}
