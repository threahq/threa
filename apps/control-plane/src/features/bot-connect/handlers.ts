import type { Request, Response } from "express"
import { z } from "zod/v4"
import { HttpError, validateRequest } from "@threahq/backend-common"
import { invalidRequest } from "../../lib/validation"
import type { BotConnectService } from "./service"

const DEVICE_CODE_GRANT = "urn:ietf:params:oauth:grant-type:device_code"

// RFC 8628 §3.1/§3.4: a public client identifies itself at both endpoints and
// the grant is bound to that id. There is no client registry; the id is what
// the device says it is, and redemption must say the same. `name`/`host` are
// what the approval page shows.
const clientIdSchema = z.string().trim().min(1).max(100)
const authorizeSchema = z.object({
  client_id: clientIdSchema,
  scope: z.string().max(500).optional(),
  name: z.string().trim().min(1).max(60).optional(),
  host: z.string().trim().min(1).max(100).optional(),
})
const tokenSchema = z.object({
  grant_type: z.literal(DEVICE_CODE_GRANT),
  device_code: z.string().min(20).max(200),
  client_id: clientIdSchema,
})
// Only consulted once `tokenSchema` has failed, to pick the RFC error code.
const grantTypeSchema = z.object({ grant_type: z.string().optional() })

/** RFC 6749 §5.1: responses carrying codes or tokens are never cached. */
function noStore(res: Response): void {
  res.setHeader("Cache-Control", "no-store")
  res.setHeader("Pragma", "no-cache")
}
const codeSchema = z.string().trim().min(8).max(12)
const lookupSchema = z.object({ code: codeSchema })
const approveSchema = z.object({
  code: codeSchema,
  workspaceId: z.string().min(1).max(64),
  workspaceName: z.string().trim().min(1).max(200),
  botId: z.string().min(1).max(64),
  botSlug: z.string().min(1).max(100),
  scope: z.string().min(1).max(500),
  apiKey: z.string().min(1).max(500),
})
const denySchema = z.object({ code: codeSchema })

interface Dependencies {
  botConnectService: BotConnectService
}

function requireUser(req: Request): string {
  if (!req.workosUserId) throw new HttpError("Unauthorized", { status: 401, code: "UNAUTHORIZED" })
  return req.workosUserId
}

export function createBotConnectHandlers({ botConnectService }: Dependencies) {
  return {
    async authorize(req: Request, res: Response) {
      noStore(res)
      const parsed = authorizeSchema.safeParse(req.body ?? {})
      if (!parsed.success) {
        // INV-32-allow: RFC 8628 §3.1 device authorization errors use the RFC 6749 §5.2 { error } body
        res.status(400).json({ error: "invalid_request" })
        return
      }
      res.json(
        await botConnectService.authorize({
          clientId: parsed.data.client_id,
          requestedName: parsed.data.name ?? null,
          requestedHost: parsed.data.host ?? null,
        })
      )
    },

    // RFC 8628 §3.5: errors are 400 with `{ error }`, so they are written here
    // rather than thrown through the `{ error, code }` HttpError formatter.
    async token(req: Request, res: Response) {
      noStore(res)
      const parsed = tokenSchema.safeParse(req.body ?? {})
      if (!parsed.success) {
        const grant = grantTypeSchema.safeParse(req.body ?? {}).data?.grant_type
        const knownGrant = grant === undefined || grant === DEVICE_CODE_GRANT
        // INV-32-allow: RFC 8628 §3.5 token endpoint errors use the RFC 6749 §5.2 { error } body
        res.status(400).json({ error: knownGrant ? "invalid_request" : "unsupported_grant_type" })
        return
      }
      const result = await botConnectService.token(parsed.data.device_code, parsed.data.client_id)
      // INV-32-allow: RFC 8628 §3.5 token endpoint errors use the RFC 6749 §5.2 { error } body
      if ("error" in result) res.status(400).json(result)
      else res.json(result)
    },

    async lookup(req: Request, res: Response) {
      requireUser(req)
      const query = validateRequest(lookupSchema, req.query, invalidRequest)
      res.json(await botConnectService.lookup(query.code))
    },

    async approve(req: Request, res: Response) {
      const workosUserId = requireUser(req)
      const body = validateRequest(approveSchema, req.body, invalidRequest)
      await botConnectService.approve({
        rawCode: body.code,
        workosUserId,
        workspaceId: body.workspaceId,
        workspaceName: body.workspaceName,
        botId: body.botId,
        botSlug: body.botSlug,
        scope: body.scope,
        apiKey: body.apiKey,
      })
      res.json({ ok: true })
    },

    async deny(req: Request, res: Response) {
      const workosUserId = requireUser(req)
      const body = validateRequest(denySchema, req.body, invalidRequest)
      await botConnectService.deny({ rawCode: body.code, workosUserId })
      res.json({ ok: true })
    },
  }
}
