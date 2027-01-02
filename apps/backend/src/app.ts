import express, { type Express, type Request } from "express"
import compression from "compression"
import cors from "cors"
import helmet from "helmet"
import cookieParser from "cookie-parser"
import pinoHttp from "pino-http"
import { randomUUID } from "crypto"
import { THREA_VERSION_HEADER, isPushRequestPath } from "@threahq/types"
import { logger } from "./lib/logger"
import {
  bigIntReplacer,
  createQueryTimingMiddleware,
  type QueryCounter,
  requestLogLevel,
  requestLogSerializers,
  sanitizeRoutePath,
} from "@threahq/backend-common"
import { createMetricsMiddleware } from "./middleware/metrics"
import type { ApiVersionLog } from "./middleware/api-version"
import { createCorsOriginChecker } from "./lib/cors"
import { isInboundWebhookUrl } from "./features/incoming-webhooks"
import { isPushReceiptPath } from "./features/push"

function routeTemplate(url: string | undefined): string {
  return sanitizeRoutePath((url ?? "").split("?")[0] ?? "")
}

function isAnonymousRequest(req: Pick<Request, "path">): boolean {
  return typeof req.path === "string" && isPushRequestPath(req.path)
}

function anonymousRequestMessage(req: Request, statusCode: number): string {
  return `${req.method} ${sanitizeRoutePath(req.path)} ${statusCode}`
}

interface CreateAppOptions {
  corsAllowedOrigins: string[]
  isProduction: boolean
  queryCounter?: QueryCounter
}

/** Largest JSON body over HTTP, and largest Socket.io message: bot runtimes send the same writes over either. */
export const MAX_REQUEST_BYTES = 10 * 1024 * 1024

export function createApp(options: CreateAppOptions): Express {
  const app = express()
  const requestLoggingIgnoredPaths = ["/health", "/readyz"]
  const metricsIgnoredPaths = [...requestLoggingIgnoredPaths, "/metrics"]

  app.set("json replacer", bigIntReplacer)

  app.set("trust proxy", 1)

  app.disable("x-powered-by")

  app.use(createMetricsMiddleware({ ignoredPaths: metricsIgnoredPaths }))

  app.use(compression({ filter: (req, res) => !res.getHeader("Content-Range") && compression.filter(req, res) }))

  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'", "'unsafe-inline'"],
          styleSrc: ["'self'", "'unsafe-inline'"],
          imgSrc: ["'self'", "data:", "blob:"],
          connectSrc: ["'self'", "ws:", "wss:"],
        },
      },
      frameguard: { action: "deny" },
      hsts: options.isProduction ? { maxAge: 31536000, includeSubDomains: true } : false,
      referrerPolicy: { policy: "strict-origin-when-cross-origin" },
    })
  )

  app.use(
    pinoHttp({
      logger,
      autoLogging: {
        ignore: (req) => requestLoggingIgnoredPaths.includes(req.url),
      },
      customLogLevel: (_req, res, err) => requestLogLevel(res.statusCode, err),
      genReqId: (req) => (req.headers["x-request-id"] as string) || randomUUID(),
      customProps: (req, res) =>
        isAnonymousRequest(req as Request)
          ? {}
          : ((res as { locals?: { apiVersionLog?: ApiVersionLog } }).locals?.apiVersionLog ?? {}),
      serializers: {
        ...requestLogSerializers,
        req: (req: Parameters<typeof requestLogSerializers.req>[0] & { raw: Request }) =>
          isAnonymousRequest(req.raw)
            ? { method: req.method, url: sanitizeRoutePath(req.raw.path) }
            : requestLogSerializers.req(req),
      },
      customSuccessMessage: (req, res) => {
        if (isAnonymousRequest(req as Request)) return anonymousRequestMessage(req as Request, res.statusCode)
        return `${req.method} ${routeTemplate(req.url)} ${res.statusCode}`
      },
      customErrorObject: (req, _res, _err, val: Record<string, unknown>) => {
        if (!isAnonymousRequest(req as Request)) return val
        const { err: _dropped, ...anonymous } = val
        return anonymous
      },
      customErrorMessage: (req, res, err) => {
        if (isAnonymousRequest(req as Request)) return anonymousRequestMessage(req as Request, res.statusCode)
        return `${req.method} ${routeTemplate(req.url)} ${res.statusCode} - ${err?.message || "Error"}`
      },
    })
  )

  app.use(
    cors({
      origin: createCorsOriginChecker(options.corsAllowedOrigins),
      credentials: true,
      exposedHeaders: [THREA_VERSION_HEADER],
    })
  )
  app.use(cookieParser())
  const jsonParser = express.json({ limit: MAX_REQUEST_BYTES })
  const urlencodedParser = express.urlencoded({ extended: true, limit: MAX_REQUEST_BYTES })
  const ownsBodyParser = (req: Request) => isInboundWebhookUrl(req.url) || isPushReceiptPath(req.path)
  app.use((req, res, next) => (ownsBodyParser(req) ? next() : jsonParser(req, res, next)))
  app.use((req, res, next) => (ownsBodyParser(req) ? next() : urlencodedParser(req, res, next)))
  if (options.queryCounter) app.use(createQueryTimingMiddleware(options.queryCounter))

  app.get("/health", (_, res) => res.json({ status: "ok" }))

  return app
}
