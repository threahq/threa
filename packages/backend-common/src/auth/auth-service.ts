import {
  AuthenticateWithSessionCookieFailureReason,
  RefreshSessionFailureReason,
  type WorkOS,
  type CookieSession,
  type RefreshSessionResponse,
} from "@workos-inc/node"
import type { SocialProvider } from "@threahq/types"
import { logger } from "../logger"
import type { WorkosConfig } from "./types"
import { createWorkosClient } from "./workos-client"

export interface AuthResult {
  success: boolean
  user?: {
    id: string
    email: string
    firstName: string | null
    lastName: string | null
    emailVerified: boolean
    permissions: string[] | null
  }
  sealedSession?: string
  refreshed: boolean
  reason?: string
  terminal?: boolean
}

export function pickSealed(result: AuthResult, original: string): string {
  return result.refreshed && result.sealedSession ? result.sealedSession : original
}

export interface AuthService {
  authenticateSession(sealedSession: string): Promise<AuthResult>
  authenticateWithCode(code: string): Promise<AuthResult>
  getAuthorizationUrl(redirectTo?: string, redirectUri?: string, options?: { provider?: SocialProvider }): string
  sendMagicAuthCode(email: string): Promise<{ ok: true } | { ok: false; reason: string }>
  authenticateWithMagicAuth(email: string, code: string): Promise<AuthResult>
  getLogoutUrl(sealedSession: string, returnTo?: string): Promise<string | null>
  revokeSession(sealedSession: string): Promise<boolean>
}

function isTerminalRefreshFailure(failure: Extract<RefreshSessionResponse, { authenticated: false }>): boolean {
  return !failure.retryable && failure.reason !== RefreshSessionFailureReason.INVALID_GRANT
}

async function authenticateOrTreatAsUnverified(session: CookieSession) {
  try {
    return await session.authenticate()
  } catch (error) {
    logger.warn({ err: error }, "Could not verify session token, trying a refresh")
    return { authenticated: false as const, reason: AuthenticateWithSessionCookieFailureReason.INVALID_JWT }
  }
}

export class WorkosAuthService implements AuthService {
  private workos: WorkOS
  private clientId: string
  private cookiePassword: string
  private redirectUri: string

  constructor(config: WorkosConfig) {
    this.clientId = config.clientId
    this.cookiePassword = config.cookiePassword
    this.redirectUri = config.redirectUri
    this.workos = createWorkosClient(config)
  }

  async authenticateSession(sealedSession: string): Promise<AuthResult> {
    if (!sealedSession) {
      return {
        success: false,
        refreshed: false,
        reason: "no_session_cookie_provided",
        terminal: true,
      }
    }

    const session = this.workos.userManagement.loadSealedSession({
      sessionData: sealedSession,
      cookiePassword: this.cookiePassword,
    })

    const authRes = await authenticateOrTreatAsUnverified(session)

    if (authRes.authenticated) {
      return {
        success: true,
        user: {
          id: authRes.user.id,
          email: authRes.user.email,
          firstName: authRes.user.firstName,
          lastName: authRes.user.lastName,
          emailVerified: authRes.user.emailVerified,
          permissions: authRes.permissions ?? null,
        },
        refreshed: false,
      }
    }

    if (authRes.reason === AuthenticateWithSessionCookieFailureReason.INVALID_JWT) {
      try {
        const refreshResult = await session.refresh({
          cookiePassword: this.cookiePassword,
        })
        if (refreshResult.authenticated && refreshResult.sealedSession) {
          logger.debug({ email: refreshResult.user.email }, "Session refreshed successfully")
          return {
            success: true,
            user: {
              id: refreshResult.user.id,
              email: refreshResult.user.email,
              firstName: refreshResult.user.firstName,
              lastName: refreshResult.user.lastName,
              emailVerified: refreshResult.user.emailVerified,
              permissions: refreshResult.permissions ?? null,
            },
            sealedSession: refreshResult.sealedSession,
            refreshed: true,
          }
        }
        if (!refreshResult.authenticated) {
          return {
            success: false,
            refreshed: false,
            reason: refreshResult.reason,
            terminal: isTerminalRefreshFailure(refreshResult),
          }
        }
      } catch (error) {
        logger.warn({ err: error, reason: authRes.reason }, "Session refresh error")
        return { success: false, refreshed: false, reason: authRes.reason, terminal: false }
      }
    }

    return {
      success: false,
      refreshed: false,
      reason: authRes.reason,
      terminal: true,
    }
  }

  async authenticateWithCode(code: string): Promise<AuthResult> {
    try {
      const { user, sealedSession } = await this.workos.userManagement.authenticateWithCode({
        code,
        clientId: this.clientId,
        session: { sealSession: true, cookiePassword: this.cookiePassword },
      })

      logger.info({ email: user.email, sealedSession: !!sealedSession }, "User authenticated with code")

      return {
        success: true,
        user: {
          id: user.id,
          email: user.email,
          firstName: user.firstName,
          lastName: user.lastName,
          emailVerified: user.emailVerified,
          permissions: null,
        },
        sealedSession: sealedSession!,
        refreshed: false,
      }
    } catch (error) {
      logger.error({ err: error }, "Authentication with code failed")
      return {
        success: false,
        refreshed: false,
        reason: "authentication_failed",
      }
    }
  }

  getAuthorizationUrl(redirectTo?: string, redirectUri?: string, options?: { provider?: SocialProvider }): string {
    if (options?.provider) {
      return this.workos.userManagement.getAuthorizationUrl({
        provider: options.provider,
        providerQueryParams: { prompt: "select_account" },
        redirectUri: redirectUri ?? this.redirectUri,
        clientId: this.clientId,
        state: redirectTo ? Buffer.from(redirectTo).toString("base64") : undefined,
      })
    }
    return this.workos.userManagement.getAuthorizationUrl({
      provider: "authkit",
      redirectUri: redirectUri ?? this.redirectUri,
      clientId: this.clientId,
      state: redirectTo ? Buffer.from(redirectTo).toString("base64") : undefined,
    })
  }

  async sendMagicAuthCode(email: string): Promise<{ ok: true } | { ok: false; reason: string }> {
    try {
      await this.workos.post("/user_management/magic_auth/send", { email })
      return { ok: true }
    } catch (error) {
      logger.error({ err: error }, "Failed to send magic auth code")
      return { ok: false, reason: "send_failed" }
    }
  }

  async authenticateWithMagicAuth(email: string, code: string): Promise<AuthResult> {
    try {
      const { user, sealedSession } = await this.workos.userManagement.authenticateWithMagicAuth({
        email,
        code,
        clientId: this.clientId,
        session: { sealSession: true, cookiePassword: this.cookiePassword },
      })

      logger.info({ userId: user.id, sealedSession: !!sealedSession }, "User authenticated with magic auth")

      return {
        success: true,
        user: {
          id: user.id,
          email: user.email,
          firstName: user.firstName,
          lastName: user.lastName,
          emailVerified: user.emailVerified,
          permissions: null,
        },
        sealedSession: sealedSession!,
        refreshed: false,
      }
    } catch (error) {
      logger.error({ err: error }, "Authentication with magic auth failed")
      return {
        success: false,
        refreshed: false,
        reason: "authentication_failed",
      }
    }
  }

  async getLogoutUrl(sealedSession: string, returnTo?: string): Promise<string | null> {
    try {
      const session = this.workos.userManagement.loadSealedSession({
        sessionData: sealedSession,
        cookiePassword: this.cookiePassword,
      })

      const resolvedReturnTo = returnTo ?? new URL(this.redirectUri).origin
      return await session.getLogoutUrl({ returnTo: resolvedReturnTo })
    } catch (error) {
      logger.error({ err: error }, "Failed to get logout URL")
      return null
    }
  }

  async revokeSession(sealedSession: string): Promise<boolean> {
    if (!sealedSession) return false
    try {
      const session = this.workos.userManagement.loadSealedSession({
        sessionData: sealedSession,
        cookiePassword: this.cookiePassword,
      })
      const authRes = await session.authenticate()
      if (!authRes.authenticated) return false
      await this.workos.userManagement.revokeSession({ sessionId: authRes.sessionId })
      return true
    } catch (error) {
      logger.error({ err: error }, "Failed to revoke WorkOS session")
      return false
    }
  }
}
