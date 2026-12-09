import express, { type Express } from "express"
import cors from "cors"
import helmet from "helmet"
import cookieParser from "cookie-parser"
import pinoHttp from "pino-http"
import { randomUUID } from "crypto"
import { logger, createCorsOriginChecker, requestLogLevel, requestLogSerializers } from "@threahq/backend-common"
import { GITHUB_WEBHOOK_PATH } from "./features/github-webhooks"

interface CreateAppOptions {
  corsAllowedOrigins: string[]
  isProduction: boolean
}

export function createApp(options: CreateAppOptions): Express {
  const app = express()
  const requestLoggingIgnoredPaths = ["/health", "/readyz"]

  app.set("trust proxy", 1)
  app.disable("x-powered-by")

  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'", "'unsafe-inline'"],
          styleSrc: ["'self'", "'unsafe-inline'"],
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
      serializers: requestLogSerializers,
    })
  )

  app.use(cors({ origin: createCorsOriginChecker(options.corsAllowedOrigins), credentials: true }))
  app.use(cookieParser())
  const jsonParser = express.json()
  app.use((req, res, next) => {
    const path = req.path.length > 1 ? req.path.replace(/\/$/, "") : req.path
    if (path === GITHUB_WEBHOOK_PATH) return next()
    return jsonParser(req, res, next)
  })
  app.use(express.urlencoded({ extended: false }))

  app.get("/health", (_, res) => res.json({ status: "ok" }))

  return app
}
