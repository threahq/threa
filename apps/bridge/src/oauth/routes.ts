import { timingSafeEqual } from "node:crypto"
import type { CookieOptions, Request, Response } from "express"
import { z } from "zod"
import { HttpError, parseCookies } from "@threahq/backend-common"
import { OAUTH_STATE_TTL_SECONDS, type SlackOAuthService } from "./service"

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

function sameSecret(cookie: string | undefined, state: string): boolean {
  if (!cookie) return false
  const left = Buffer.from(cookie)
  const right = Buffer.from(state)
  return left.length === right.length && timingSafeEqual(left, right)
}

const INSTALLED_PAGE = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Slack connected</title></head>
<body style="font: 16px/1.5 system-ui, sans-serif; max-width: 28rem; margin: 12vh auto 0; padding: 0 1.25rem">
<h1>Slack connected</h1>
<p>Your Slack history is being copied into memory. You can close this page.</p>
</body>
</html>
`

export function createOAuthHandlers(deps: { oauth: SlackOAuthService; publicUrl: string }) {
  const cookie = oauthStateCookie(deps.publicUrl)

  return {
    async install(_req: Request, res: Response) {
      const { state, authorizeUrl } = await deps.oauth.begin()
      res.cookie(cookie.name, state, { ...cookie.options, maxAge: OAUTH_STATE_TTL_SECONDS * 1000 })
      res.setHeader("Cache-Control", "no-store")
      res.redirect(302, authorizeUrl)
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
      await deps.oauth.complete({ state: query.data.state, code: query.data.code })
      res.setHeader("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'")
      res.setHeader("Referrer-Policy", "no-referrer")
      res.setHeader("X-Frame-Options", "DENY")
      res.status(200).type("html").send(INSTALLED_PAGE)
    },
  }
}
