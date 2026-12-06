import { timingSafeEqual } from "node:crypto"
import type { CookieOptions, Request, Response } from "express"
import { z } from "zod"
import { HttpError, parseCookies } from "@threahq/backend-common"
import { INSTALLED_PAGE, LINK_NOT_FOUND_PAGE, NOT_ELIGIBLE_PAGE, sendPage, SIGN_IN_FAILED_PAGE } from "./pages"
import { OAUTH_STATE_TTL_SECONDS, type InstallOutcome, type SlackOAuthService } from "./service"

/**
 * Binds the install to the browser that started it. `__Host-` requires Secure, which a plain-http localhost origin
 * cannot set, so the prefix follows the public origin's scheme. Lax, because it must ride the top-level redirect back
 * from Slack.
 */
export function oauthStateCookie(publicUrl: string): { name: string; options: CookieOptions } {
  const secure = new URL(publicUrl).protocol === "https:"
  return {
    name: `${secure ? "__Host-" : ""}bridge_oauth_state`,
    options: { secure, httpOnly: true, path: "/", sameSite: "lax" },
  }
}

const callbackSchema = z.union([
  z.object({ error: z.string().max(200) }),
  z.object({ code: z.string().min(1).max(500), state: z.string().min(1).max(200) }),
])

const connectSchema = z.object({
  link: z
    .string()
    .min(1)
    .max(200)
    .regex(/^[A-Za-z0-9_-]+$/),
})

function sameSecret(cookie: string | undefined, state: string): boolean {
  if (!cookie) return false
  const left = Buffer.from(cookie)
  const right = Buffer.from(state)
  return left.length === right.length && timingSafeEqual(left, right)
}

const OUTCOME_PAGES = {
  installed: INSTALLED_PAGE,
  not_eligible: NOT_ELIGIBLE_PAGE,
  link_not_found: LINK_NOT_FOUND_PAGE,
  failed: SIGN_IN_FAILED_PAGE,
} satisfies Record<Exclude<InstallOutcome["kind"], "signed_in">, unknown>

export function createOAuthHandlers(deps: { oauth: SlackOAuthService; publicUrl: string }) {
  const cookie = oauthStateCookie(deps.publicUrl)

  async function begin(res: Response, linkToken: string | null) {
    const { state, authorizeUrl } = await deps.oauth.begin(linkToken)
    res.cookie(cookie.name, state, { ...cookie.options, maxAge: OAUTH_STATE_TTL_SECONDS * 1000 })
    res.setHeader("Cache-Control", "no-store")
    // The request URL may carry memory's link token; Slack's page must not see it as the referrer.
    res.setHeader("Referrer-Policy", "no-referrer")
    res.redirect(302, authorizeUrl)
  }

  return {
    async install(_req: Request, res: Response) {
      await begin(res, null)
    },

    /** `/slack/install` for `memory connect`: memory's link token rides the state row through Slack, never a URL. */
    async connect(req: Request, res: Response) {
      const query = connectSchema.safeParse(req.query)
      if (!query.success) {
        throw new HttpError("The sign-in link is missing or malformed; run memory connect again", {
          status: 400,
          code: "INVALID_REQUEST",
        })
      }
      await begin(res, query.data.link)
    },

    async callback(req: Request, res: Response) {
      res.setHeader("Cache-Control", "no-store")
      const stateCookie = parseCookies(req.headers.cookie ?? "")[cookie.name]
      res.clearCookie(cookie.name, cookie.options)
      const query = callbackSchema.safeParse(req.query)
      if (!query.success) {
        throw new HttpError("The install callback is missing its code or state", {
          status: 400,
          code: "INVALID_REQUEST",
        })
      }
      if ("error" in query.data) {
        throw new HttpError("The install was cancelled in Slack", { status: 400, code: "OAUTH_DENIED" })
      }
      if (!sameSecret(stateCookie, query.data.state)) {
        throw new HttpError("Finish the install in the browser that started it", { status: 400, code: "INVALID_STATE" })
      }
      const outcome = await deps.oauth.complete({ state: query.data.state, code: query.data.code })
      if (outcome.kind === "signed_in") {
        res.setHeader("Referrer-Policy", "no-referrer")
        res.redirect(302, outcome.finishUrl)
        return
      }
      sendPage(res, OUTCOME_PAGES[outcome.kind])
    },
  }
}
