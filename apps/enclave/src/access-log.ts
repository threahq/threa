import pinoHttp from "pino-http"
import { logger as baseLogger } from "@threahq/agent-runtime/logger"
import { randomUUID } from "crypto"

export const accessLog = pinoHttp({
  logger: baseLogger.child({ name: "enclave-access" }),
  autoLogging: {
    ignore: (req) => ["/healthz", "/readyz", "/pubkey"].includes(req.url ?? ""),
  },
  customLogLevel: (_req, res, err) => {
    if (res.statusCode >= 500 || err) return "error"
    if (res.statusCode >= 400) return "warn"
    return "info"
  },
  genReqId: (req) => (req.headers["x-request-id"] as string) || randomUUID(),
  redact: {
    paths: ["req.headers.authorization", "req.headers.cookie", "res.headers['set-cookie']", "req.body", "res.body"],
    censor: "[REDACTED]",
  },
  serializers: {
    req: (req) => ({
      id: req.id,
      method: req.method,
      url: req.url,
    }),
    res: (res) => ({
      statusCode: res.statusCode,
    }),
  },
})
