import { randomBytes, timingSafeEqual } from "node:crypto"
import type { CookieOptions, Request, Response } from "express"
import { z } from "zod"
import { HttpError, parseCookies, validateRequest } from "@threahq/backend-common"
import { principalOf } from "../auth/middleware"
import { invalidRequest } from "../validation"
import {
  codeNotFoundPage,
  confirmPage,
  continuePage,
  enterCodePage,
  finishedPage,
  finishRefusedPage,
  formExpiredPage,
  type Page,
} from "./pages"
import type { ConnectService } from "./service"

const DEVICE_CODE_GRANT = "urn:ietf:params:oauth:grant-type:device_code"

const PAGE_CSP = "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'"

const clientIdSchema = z.string().trim().min(1).max(100)
const authorizeSchema = z.object({
  client_id: clientIdSchema,
  scope: z.string().max(500).optional(),
  host: z.string().trim().min(1).max(100).optional(),
})
const tokenSchema = z.object({
  grant_type: z.literal(DEVICE_CODE_GRANT),
  device_code: z.string().min(20).max(200),
  client_id: clientIdSchema,
})
const grantTypeSchema = z.object({ grant_type: z.string().optional() })
const codeSchema = z.string().trim().min(1).max(20)
const confirmSchema = z.object({ code: codeSchema, csrf: z.string().min(1).max(200) })
const secretSchema = z.string().min(1).max(200)
const pageQuerySchema = z.object({ code: codeSchema })
const finishQuerySchema = z.object({ nonce: secretSchema })
const vouchSchema = z.object({
  linkToken: secretSchema,
  externalUserId: z.string().min(1).max(200),
  externalTeamId: z.string().min(1).max(200),
})

export function connectCookies(publicUrl: string) {
  const secure = new URL(publicUrl).protocol === "https:"
  const prefix = secure ? "__Host-" : ""
  const base: CookieOptions = { secure, httpOnly: true, path: "/" }
  return {
    csrf: { name: `${prefix}mem_csrf`, options: { ...base, sameSite: "strict" } satisfies CookieOptions },
    binding: { prefix: `${prefix}mem_connect_`, options: { ...base, sameSite: "lax" } satisfies CookieOptions },
  }
}

function noStore(res: Response): void {
  res.setHeader("Cache-Control", "no-store")
  res.setHeader("Pragma", "no-cache")
}

function sendPage(res: Response, page: Page): void {
  noStore(res)
  res.setHeader("Content-Security-Policy", PAGE_CSP)
  res.setHeader("Referrer-Policy", "no-referrer")
  res.setHeader("X-Frame-Options", "DENY")
  // INV-32-allow: browser sign-in pages render HTML at their own status
  res.status(page.status).type("html").send(page.html)
}

function sameSecret(cookie: string | undefined, field: string): boolean {
  if (!cookie) return false
  const left = Buffer.from(cookie)
  const right = Buffer.from(field)
  return left.length === right.length && timingSafeEqual(left, right)
}

function notConfigured(): never {
  throw new HttpError("Sign-in is not configured on this service", { status: 404, code: "CONNECT_NOT_CONFIGURED" })
}

const CSRF_COOKIE_VALUE = /^[A-Za-z0-9_-]{43}$/

export function createConnectHandlers(deps: { connectService: ConnectService | null }) {
  const cookies = deps.connectService ? connectCookies(deps.connectService.publicUrl) : null
  const configured = () => {
    if (!deps.connectService || !cookies) return notConfigured()
    return { service: deps.connectService, cookies }
  }

  return {
    async authorize(req: Request, res: Response) {
      const { service } = configured()
      noStore(res)
      const parsed = authorizeSchema.safeParse(req.body ?? {})
      if (!parsed.success) {
        // INV-32-allow: RFC 8628 §3.1 device authorization errors use the RFC 6749 §5.2 { error } body
        res.status(400).json({ error: "invalid_request" })
        return
      }
      res.json(await service.authorize({ clientId: parsed.data.client_id, requestedHost: parsed.data.host ?? null }))
    },

    async token(req: Request, res: Response) {
      const { service } = configured()
      noStore(res)
      const parsed = tokenSchema.safeParse(req.body ?? {})
      if (!parsed.success) {
        const grant = grantTypeSchema.safeParse(req.body ?? {}).data?.grant_type
        const knownGrant = grant === undefined || grant === DEVICE_CODE_GRANT
        // INV-32-allow: RFC 8628 §3.5 token endpoint errors use the RFC 6749 §5.2 { error } body
        res.status(400).json({ error: knownGrant ? "invalid_request" : "unsupported_grant_type" })
        return
      }
      const result = await service.token(parsed.data.device_code, parsed.data.client_id)
      // INV-32-allow: RFC 8628 §3.5 token endpoint errors use the RFC 6749 §5.2 { error } body
      if ("error" in result) res.status(400).json(result)
      else res.json(result)
    },

    async page(req: Request, res: Response) {
      const { service, cookies } = configured()
      const query = pageQuerySchema.safeParse(req.query)
      if (!query.success) {
        sendPage(res, enterCodePage())
        return
      }
      const grant = await service.confirmable(query.data.code)
      if (!grant) {
        sendPage(res, codeNotFoundPage())
        return
      }
      const existing = parseCookies(req.headers.cookie ?? "")[cookies.csrf.name]
      const csrf = existing && CSRF_COOKIE_VALUE.test(existing) ? existing : randomBytes(32).toString("base64url")
      res.cookie(cookies.csrf.name, csrf, cookies.csrf.options)
      sendPage(res, confirmPage({ userCode: grant.userCode, requestedHost: grant.requestedHost, csrf }))
    },

    async confirm(req: Request, res: Response) {
      const { service, cookies } = configured()
      const body = confirmSchema.safeParse(req.body ?? {})
      const csrfCookie = parseCookies(req.headers.cookie ?? "")[cookies.csrf.name]
      if (!body.success || !sameSecret(csrfCookie, body.data.csrf)) {
        sendPage(res, formExpiredPage())
        return
      }
      const confirmed = await service.confirm(body.data.code)
      if (!confirmed) {
        sendPage(res, codeNotFoundPage())
        return
      }
      res.cookie(`${cookies.binding.prefix}${confirmed.grantId}`, confirmed.browserBinding, {
        ...cookies.binding.options,
        expires: confirmed.expiresAt,
      })
      sendPage(res, continuePage(confirmed.signInUrl))
    },

    async finish(req: Request, res: Response) {
      const { service, cookies } = configured()
      const query = finishQuerySchema.safeParse(req.query)
      const bindings = Object.entries(parseCookies(req.headers.cookie ?? ""))
        .filter(([name]) => name.startsWith(cookies.binding.prefix))
        .map(([, value]) => value)
      const approvedGrantId = query.success ? await service.finish(query.data.nonce, bindings) : null
      if (!approvedGrantId) {
        sendPage(res, finishRefusedPage())
        return
      }
      res.clearCookie(`${cookies.binding.prefix}${approvedGrantId}`, cookies.binding.options)
      sendPage(res, finishedPage())
    },

    async vouch(req: Request, res: Response) {
      const { service } = configured()
      const body = validateRequest(vouchSchema, req.body, invalidRequest("body"))
      res.json(await service.vouch(principalOf(req, "integration"), body))
    },
  }
}
