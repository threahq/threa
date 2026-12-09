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

/** Client ip + user-agent for own-handler auth_log rows. CP sets `trust proxy`. */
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
  .object({ code: z.unknown(), state: z.unknown() })
  .catch({ code: undefined, state: undefined })

const callbackSchema = z.object({
  code: z.string().min(1),
  state: z.string().optional(),
})

const magicSendSchema = z.object({
  email: z.email(),
})

// `intent=add` is required: today the verify endpoint only powers the
// add-account flow. If a plain magic-auth sign-in ever lands, widen this.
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
  /** Owns the park/coalesce cookie-mutation sequence for the add-account flow. */
  accountsService: AccountsService
  /** Base URL of the frontend app. Empty string for same-origin. */
  frontendUrl: string
  /**
   * Forwarded hosts that get a dedicated WorkOS redirect URI and are trusted
   * as redirect targets in the callback.
   * Used for origins that can't share cookies with the default redirect host,
   * e.g. the backoffice at admin.threa.io.
   */
  dedicatedRedirectHosts: string[]
  /** Records the auth failures WorkOS structurally cannot see (best-effort). */
  authLogService: AuthLogService
  /** Joins a signed-in user to their email domain's org workspace. */
  workspaceService: ControlPlaneWorkspaceService
}

/**
 * The original client-facing host the request arrived on.
 *
 * Prefer the router-set `ORIGINAL_HOST_HEADER`: Railway's edge proxy fronts the
 * control-plane and overwrites the standard `X-Forwarded-Host` with its own
 * ingress hostname, so that header can't be trusted to name the real client
 * host here. The custom header survives Railway. Fall back to `X-Forwarded-Host`
 * for local dev / tests, where the request reaches the control-plane directly
 * (no Railway) and the standard header is accurate.
 */
function readForwardedHost(req: Request): string | undefined {
  const original = req.headers[ORIGINAL_HOST_HEADER.toLowerCase()]
  if (typeof original === "string" && original.length > 0) return original
  const xForwardedHost = req.headers["x-forwarded-host"]
  return typeof xForwardedHost === "string" && xForwardedHost.length > 0 ? xForwardedHost : undefined
}

/** Is `host` a trusted redirect target? */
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

      // Capture the forwarded host so the callback can redirect back to the correct origin.
      // The workspace-router (and backoffice-router) set ORIGINAL_HOST_HEADER on all proxied
      // requests; we cross-check against the allow-list before trusting it.
      const forwardedHost = readForwardedHost(req)
      const hostTrusted = !!forwardedHost && isTrustedHost(forwardedHost, dedicatedRedirectHosts)

      const isAdd = intent === "add"
      const provider = SOCIAL_PROVIDERS.find((p) => p === providerRaw)

      // Bare `intent=add` with no provider: hand off to the in-app picker. The
      // hosted AuthKit UI silent-refreshes through its own session cookie, so
      // we can't reliably force an account picker through it. The picker page
      // lets the user choose Google / Microsoft (provider-direct, bypasses
      // AuthKit) or Email code (Magic Auth) instead.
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
        // Hosts on the dedicated list get their own WorkOS redirect URI so the
        // session cookie lands on the correct origin directly — the default
        // "single canonical callback + state redirect" flow can't work across
        // origins that don't share a cookie domain.
        if (dedicatedRedirectHosts.includes(forwardedHost)) {
          redirectUriOverride = `https://${forwardedHost}/api/auth/callback`
        }
      }

      // Multi-account add flow: prefix an `add|` sentinel onto the plaintext
      // state so the callback peels it back off and runs the park/coalesce
      // path. With a social provider the IdP itself shows an account picker
      // (we pass `prompt=select_account` through `getAuthorizationUrl`), so
      // a *different* WorkOS user can actually land in the callback.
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
      // "host|path" state redirects back to the original forwarded host when
      // it's trusted; otherwise fall back to the canonical frontend origin.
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
          // A successful add makes the just-authenticated account active. The
          // pre-add state path belongs to the previous (now parked) account;
          // routing there 403s and bounces straight back via the workspace
          // resolve→switchAccount path, silently undoing the add. Land on the
          // workspace picker instead; ?accountAdded=1 lets the app drop its
          // stale last-workspace pointer so it can't redirect into the old account.
          redirectPath = "/workspaces?accountAdded=1"
        } else {
          // No throw mid-OAuth-callback: the user keeps their existing session
          // and the frontend surfaces the refusal from the query param.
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

      // Where we land on a same-app redirect (no WorkOS round-trip). Falls
      // back to the configured frontend origin, then "/" — same precedence the
      // full-logout path uses below.
      const sameAppOrigin =
        forwardedHost && isTrustedHost(forwardedHost, dedicatedRedirectHosts)
          ? `https://${forwardedHost}`
          : frontendUrl || "/"

      // scope=current: revoke just the active session and promote a parked
      // alt, keeping the user signed in as the next account. The service
      // owns the auth → alt-check → revoke + promote sequence; here we just
      // act on the outcome. A `false` return (no session, no parked alt, or
      // auth failed) falls through to the full-logout path below.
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

      // Logout ≠ remove: clear every parked alt cookie too, but leave their
      // WorkOS sessions intact (explicit revoke is the /api/accounts/remove
      // path). This just empties the local cookie jar of all accounts.
      for (const { slot } of sessionCookies.readAlts(req.cookies)) {
        sessionCookies.clearAlt(res, slot)
      }

      if (session) {
        // For dedicated-redirect-host sessions, tell WorkOS to single-logout
        // back to the same origin the user started on. Without this override,
        // WorkOS would redirect to the default `WORKOS_REDIRECT_URI`'s origin
        // and the user would land on the wrong frontend (e.g. the main app
        // when they started on the backoffice).
        const returnTo =
          forwardedHost && dedicatedRedirectHosts.includes(forwardedHost) ? `https://${forwardedHost}` : undefined
        const logoutUrl = await authService.getLogoutUrl(session, returnTo)
        if (logoutUrl) {
          return res.redirect(logoutUrl)
        }
      }

      // Fallback when there's no session or getLogoutUrl returned null.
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
      // Always reply 200 regardless of the underlying outcome — leaking
      // "no user for this email" turns this into an account-existence oracle.
      // Errors are logged inside the service.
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
        // Surface the same code the OAuth callback uses so the frontend can
        // render the same toast ("max accounts reached") without branching.
        return res.status(409).json({ ok: false, code: parked.code })
      }
      // Mirror the OAuth callback's post-add landing: workspace picker with
      // `accountAdded=1` so the SPA drops its stale last-workspace pointer.
      res.json({ ok: true, redirectPath: "/workspaces?accountAdded=1" })
    },
  }
}
