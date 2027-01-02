import type { Request, Response } from "express"
import { z } from "zod/v4"
import {
  HttpError,
  displayNameFromWorkos,
  logger,
  optionalQueryString,
  validateRequest,
  type AuthService,
  type SessionCookies,
} from "@threahq/backend-common"
import { MAGIC_CODE_LENGTH, ORIGINAL_HOST_HEADER, SOCIAL_PROVIDERS } from "@threahq/types"
import type { AccountsService } from "../accounts"
import type { AuthLogRequestContext, AuthLogService } from "../auth-log"
import type { ControlPlaneWorkspaceService } from "../workspaces"
import { claimOrgWorkspacesOnSignIn } from "./claim-org-workspaces"
import { parseCallbackState, splitInnerState } from "./callback-state"

function authLogContext(req: Request, email: string | null): AuthLogRequestContext {
  const userAgent = req.headers["user-agent"]
  return {
    email,
    ip: req.ip ?? null,
    userAgent: typeof userAgent === "string" && userAgent.length > 0 ? userAgent : null,
  }
}

const loginQuerySchema = z.object({
  redirect_to: optionalQueryString,
  intent: optionalQueryString,
  provider: optionalQueryString,
})

const callbackSourceSchema = z
  .object({ code: z.unknown().optional(), state: z.unknown().optional() })
  .catch({ code: undefined, state: undefined })

const callbackSchema = z.object({
  code: z.string().min(1),
  state: z.string().optional(),
})

const magicSendSchema = z.object({
  email: z.email(),
})

const magicVerifySchema = z.object({
  email: z.email(),
  code: z.string().length(MAGIC_CODE_LENGTH),
  intent: z.literal("add"),
})

const logoutQuerySchema = z.object({
  scope: z.enum(["current"]).optional(),
})

interface Dependencies {
  authService: AuthService
  sessionCookies: SessionCookies
  accountsService: AccountsService
  frontendUrl: string
  dedicatedRedirectHosts: string[]
  authLogService: AuthLogService
  workspaceService: ControlPlaneWorkspaceService
}

function readForwardedHost(req: Request): string | undefined {
  const original = req.headers[ORIGINAL_HOST_HEADER.toLowerCase()]
  if (typeof original === "string" && original.length > 0) return original
  const xForwardedHost = req.headers["x-forwarded-host"]
  return typeof xForwardedHost === "string" && xForwardedHost.length > 0 ? xForwardedHost : undefined
}

function isTrustedHost(host: string, dedicatedHosts: string[]): boolean {
  return dedicatedHosts.includes(host)
}

export function createControlPlaneAuthHandlers({
  authService,
  sessionCookies,
  accountsService,
  frontendUrl,
  dedicatedRedirectHosts,
  authLogService,
  workspaceService,
}: Dependencies) {
  return {
    async login(req: Request, res: Response) {
      const { redirect_to: redirectTo, intent, provider: providerRaw } = validateRequest(loginQuerySchema, req.query)

      const forwardedHost = readForwardedHost(req)
      const hostTrusted = !!forwardedHost && isTrustedHost(forwardedHost, dedicatedRedirectHosts)

      const isAdd = intent === "add"
      const provider = SOCIAL_PROVIDERS.find((p) => p === providerRaw)

      if (isAdd && !provider) {
        const targetOrigin = hostTrusted && forwardedHost ? `https://${forwardedHost}` : frontendUrl
        const qs = new URLSearchParams()
        if (redirectTo) qs.set("redirect_to", redirectTo)
        const q = qs.toString()
        return res.redirect(`${targetOrigin}/add-account${q ? `?${q}` : ""}`)
      }

      let statePayload = redirectTo
      let redirectUriOverride: string | undefined
      if (hostTrusted && forwardedHost) {
        statePayload = `${forwardedHost}|${redirectTo || "/"}`
        if (dedicatedRedirectHosts.includes(forwardedHost)) {
          redirectUriOverride = `https://${forwardedHost}/api/auth/callback`
        }
      }

      if (isAdd) {
        statePayload = `add|${statePayload ?? ""}`
      }

      const url = authService.getAuthorizationUrl(
        statePayload,
        redirectUriOverride,
        provider ? { provider } : undefined
      )
      res.redirect(url)
    },

    async callback(req: Request, res: Response) {
      const fromQuery = validateRequest(callbackSourceSchema, req.query)
      const fromBody = validateRequest(callbackSourceSchema, req.body)
      const parsed = callbackSchema.safeParse({
        code: fromQuery.code || fromBody.code,
        state: fromQuery.state || fromBody.state,
      })
      if (!parsed.success) {
        throw new HttpError("Missing or invalid authorization code", { status: 400, code: "INVALID_CALLBACK" })
      }

      const { code, state } = parsed.data
      const result = await authService.authenticateWithCode(code)

      if (!result.success || !result.user || !result.sealedSession) {
        void authLogService.recordCallbackFailure(authLogContext(req, null))
        throw new HttpError("Authentication failed", { status: 401, code: "AUTH_FAILED" })
      }

      const { isAdd, innerState } = parseCallbackState(state)

      const { host, redirectPath: basePath } = splitInnerState(innerState)
      let redirectPath = basePath
      const appOrigin = host && isTrustedHost(host, dedicatedRedirectHosts) ? `https://${host}` : frontendUrl

      if (isAdd) {
        const parked = await accountsService.addAndParkActive(
          res,
          req.cookies,
          sessionCookies.read(req.cookies),
          result.sealedSession,
          result.user.id
        )
        if (parked.ok) {
          redirectPath = "/workspaces?accountAdded=1"
        } else {
          redirectPath += `${redirectPath.includes("?") ? "&" : "?"}accountError=${encodeURIComponent(parked.code)}`
        }
      } else {
        sessionCookies.set(res, result.sealedSession)
        await claimOrgWorkspacesOnSignIn(workspaceService, {
          ...result.user,
          name: displayNameFromWorkos(result.user),
        })
      }
      res.redirect(`${appOrigin}${redirectPath}`)
    },

    async logout(req: Request, res: Response) {
      const session = sessionCookies.read(req.cookies)
      const forwardedHost = readForwardedHost(req)
      const queryParse = logoutQuerySchema.safeParse(req.query)
      const scope = queryParse.success ? queryParse.data.scope : undefined

      const sameAppOrigin =
        forwardedHost && isTrustedHost(forwardedHost, dedicatedRedirectHosts)
          ? `https://${forwardedHost}`
          : frontendUrl || "/"

      if (scope === "current") {
        try {
          if (await accountsService.removeCurrentAndPromote(res, req.cookies, session)) {
            return res.redirect(sameAppOrigin)
          }
        } catch (err) {
          logger.warn({ err }, "Promoting a parked account failed, logging out every account instead")
        }
      }

      sessionCookies.clear(res)

      for (const { slot } of sessionCookies.readAlts(req.cookies)) {
        sessionCookies.clearAlt(res, slot)
      }

      if (session) {
        const returnTo =
          forwardedHost && dedicatedRedirectHosts.includes(forwardedHost) ? `https://${forwardedHost}` : undefined
        const logoutUrl = await authService.getLogoutUrl(session, returnTo)
        if (logoutUrl) {
          return res.redirect(logoutUrl)
        }
      }

      res.redirect(sameAppOrigin)
    },

    async me(req: Request, res: Response) {
      const authUser = req.authUser
      if (!authUser) {
        throw new HttpError("Not authenticated", { status: 401, code: "NOT_AUTHENTICATED" })
      }

      const name = displayNameFromWorkos(authUser)
      res.json({
        id: authUser.id,
        email: authUser.email,
        name,
      })
    },

    async magicSend(req: Request, res: Response) {
      const parsed = magicSendSchema.safeParse(req.body)
      if (!parsed.success) {
        throw new HttpError("Invalid email", { status: 400, code: "INVALID_EMAIL" })
      }
      await authService.sendMagicAuthCode(parsed.data.email)
      res.json({ ok: true })
    },

    async magicVerify(req: Request, res: Response) {
      const parsed = magicVerifySchema.safeParse(req.body)
      if (!parsed.success) {
        throw new HttpError("Invalid verification payload", { status: 400, code: "INVALID_VERIFY" })
      }
      const { email, code } = parsed.data

      const result = await authService.authenticateWithMagicAuth(email, code)
      if (!result.success || !result.user || !result.sealedSession) {
        void authLogService.recordMagicAuthVerifyFailure(authLogContext(req, email))
        throw new HttpError("Invalid or expired code", { status: 401, code: "INVALID_CODE" })
      }

      const parked = await accountsService.addAndParkActive(
        res,
        req.cookies,
        sessionCookies.read(req.cookies),
        result.sealedSession,
        result.user.id
      )
      if (!parked.ok) {
        return res.status(409).json({ ok: false, code: parked.code })
      }
      res.json({ ok: true, redirectPath: "/workspaces?accountAdded=1" })
    },
  }
}
