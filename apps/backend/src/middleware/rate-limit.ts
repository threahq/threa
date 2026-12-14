import { createHash } from "crypto"
import type { Request, RequestHandler, Response } from "express"
import { createRateLimit, getClientIp, type RateLimitRejection } from "@threahq/backend-common"
import { BOT_KEY_PREFIX } from "@threahq/types"
import { isInboundWebhookUrl, isSlackWebhookUrl } from "../features/incoming-webhooks"
import { isRoutablePushReceiptPath } from "../features/push"
import { isWebClientSessionRequest } from "./public-api-auth"

export interface RateLimiterSet {
  globalBaseline: RequestHandler
  auth: RequestHandler
  search: RequestHandler
  upload: RequestHandler
  emojiImport: RequestHandler
  messageCreate: RequestHandler
  referenceAudience: RequestHandler
  commandDispatch: RequestHandler
  pushTest: RequestHandler
  pushReceipt: RequestHandler
  calls: RequestHandler
  callsStart: RequestHandler
  perfCapture: RequestHandler
  publicApiWorkspace: RequestHandler
  publicApiKey: RequestHandler
  publicApiBotKey: RequestHandler
  publicApiSession: RequestHandler
  incomingWebhookIp: RequestHandler
  incomingWebhookHook: RequestHandler
}

function respondToWebhookLimit(req: Request, res: Response, rejection: RateLimitRejection): void {
  if (isSlackWebhookUrl(req.originalUrl)) {
    res.setHeader("Retry-After", String(rejection.retryAfterSeconds))
    res.status(429).type("text/plain").send("rate_limited")
    return
  }
  respondToPublicApiLimit(req, res, rejection)
}

function respondToPublicApiLimit(_req: Request, res: Response, rejection: RateLimitRejection): void {
  res.setHeader("Retry-After", String(rejection.retryAfterSeconds))
  res.status(429).json({
    error: "Rate limit exceeded",
    code: "RATE_LIMITED",
    limit: rejection.limit,
    windowMs: rejection.windowMs,
  })
}

export interface RateLimiterConfig {
  globalMax: number
  authMax: number
}

function userScopeKey(req: Request): string {
  return req.workosUserId || getClientIp(req, "unknown")
}

function bearerToken(req: Request): string | null {
  const authHeader = req.headers.authorization
  return authHeader?.startsWith("Bearer ") ? authHeader.slice(7) : null
}

function isBotKey(req: Request): boolean {
  return bearerToken(req)?.startsWith(BOT_KEY_PREFIX) ?? false
}

function publicApiKeyScopeKey(req: Request): string {
  const token = bearerToken(req)
  if (!token) return getClientIp(req, "unknown")
  const hash = createHash("sha256").update(token).digest("hex").slice(0, 16)
  return `apikey:${hash}`
}

export function createRateLimiters(config: RateLimiterConfig): RateLimiterSet {
  return {
    globalBaseline: createRateLimit({
      name: "global",
      windowMs: 60_000,
      max: config.globalMax,
      key: (req) => getClientIp(req, "unknown"),
      skip: (req) =>
        isInboundWebhookUrl(req.originalUrl) || (req.method === "POST" && isRoutablePushReceiptPath(req.path)),
    }),

    auth: createRateLimit({
      name: "auth",
      windowMs: 60_000,
      max: config.authMax,
      key: (req) => getClientIp(req, "unknown"),
    }),

    search: createRateLimit({
      name: "search",
      windowMs: 60_000,
      max: 30,
      key: userScopeKey,
    }),

    upload: createRateLimit({
      name: "upload",
      windowMs: 60_000,
      max: 60,
      key: (req) => req.workosUserId || publicApiKeyScopeKey(req),
    }),

    emojiImport: createRateLimit({
      name: "emoji-import",
      windowMs: 10 * 60_000,
      max: 10,
      key: userScopeKey,
    }),

    messageCreate: createRateLimit({
      name: "message-create",
      windowMs: 60_000,
      max: 120,
      key: userScopeKey,
    }),

    referenceAudience: createRateLimit({
      name: "reference-audience",
      windowMs: 60_000,
      max: 60,
      key: userScopeKey,
    }),

    commandDispatch: createRateLimit({
      name: "command-dispatch",
      windowMs: 60_000,
      max: 30,
      key: userScopeKey,
    }),

    pushTest: createRateLimit({
      name: "push-test",
      windowMs: 60_000,
      max: 6,
      key: userScopeKey,
    }),

    pushReceipt: createRateLimit({
      name: "push-receipt",
      windowMs: 60_000,
      max: 240,
      key: (req) => getClientIp(req, "unknown"),
    }),

    calls: createRateLimit({
      name: "calls",
      windowMs: 60_000,
      max: 240,
      key: userScopeKey,
    }),

    callsStart: createRateLimit({
      name: "calls-start",
      windowMs: 60_000,
      max: 12,
      key: userScopeKey,
    }),

    perfCapture: createRateLimit({
      name: "perf-capture",
      windowMs: 60_000,
      max: 6,
      key: userScopeKey,
    }),

    publicApiWorkspace: createRateLimit({
      name: "public-api-workspace",
      windowMs: 60_000,
      max: 600,
      key: (req) => req.params.workspaceId || getClientIp(req, "unknown"),
      skip: isWebClientSessionRequest,
      respond: respondToPublicApiLimit,
    }),

    publicApiKey: createRateLimit({
      name: "public-api-key",
      windowMs: 60_000,
      max: 60,
      key: publicApiKeyScopeKey,
      skip: (req) => isBotKey(req) || isWebClientSessionRequest(req),
      respond: respondToPublicApiLimit,
    }),

    publicApiSession: createRateLimit({
      name: "public-api-session",
      windowMs: 60_000,
      max: 60,
      key: (req) => `session:${req.user!.id}`,
      skip: (req) => !req.sessionPermissions,
      respond: respondToPublicApiLimit,
    }),

    publicApiBotKey: createRateLimit({
      name: "public-api-bot-key",
      windowMs: 60_000,
      max: 300,
      key: publicApiKeyScopeKey,
      skip: (req) => !isBotKey(req),
      respond: respondToPublicApiLimit,
    }),

    incomingWebhookIp: createRateLimit({
      name: "incoming-webhook-ip",
      windowMs: 60_000,
      max: 300,
      key: (req) => getClientIp(req, "unknown"),
      respond: respondToWebhookLimit,
    }),

    incomingWebhookHook: createRateLimit({
      name: "incoming-webhook-hook",
      windowMs: 60_000,
      max: 60,
      key: (req) => req.params.hookId,
      respond: respondToWebhookLimit,
    }),
  }
}
