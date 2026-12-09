import { startServer } from "./server"
import { logger } from "./lib/logger"
import { classifyGlobalCrash, serializeCrashReason } from "./lib/crash-policy"
import { runWithShutdownWatchdog } from "@threahq/backend-common"

const SHUTDOWN_TIMEOUT_MS = 15_000

const { stop, fastShutdown, analyticsReporter } = await startServer()

if (fastShutdown) {
  logger.info("Fast shutdown enabled - graceful shutdown disabled")
}

let isShuttingDown = false
async function shutdown(code: number) {
  if (isShuttingDown) return
  isShuttingDown = true

  if (fastShutdown) {
    logger.info("Fast shutdown - skipping graceful shutdown")
    process.exit(code)
  }

  await runWithShutdownWatchdog({
    timeoutMs: SHUTDOWN_TIMEOUT_MS,
    shutdown: async () => {
      try {
        await stop()
      } catch (err) {
        logger.error({ err }, "Error during graceful shutdown")
      }
    },
    onComplete: () => process.exit(code),
    onTimeout: () => {
      logger.fatal({ timeoutMs: SHUTDOWN_TIMEOUT_MS }, "Graceful shutdown timed out — forcing exit")
      process.exit(code)
    },
  })
}

process.on("SIGTERM", () => shutdown(0))
process.on("SIGINT", () => shutdown(0))
process.on("SIGHUP", () => shutdown(0))

process.on("uncaughtException", (err) => {
  const decision = classifyGlobalCrash("uncaughtException", err)
  analyticsReporter.captureException(err, {
    properties: { source: "uncaughtException", classification: decision.classification, fatal: decision.isFatal },
  })
  if (!decision.isFatal) {
    logger.warn({ err, classification: decision.classification }, decision.logMessage)
    return
  }

  logger.fatal({ err, classification: decision.classification }, decision.logMessage)
  void shutdown(1)
})

process.on("unhandledRejection", (reason) => {
  const reasonInfo = serializeCrashReason(reason)
  const decision = classifyGlobalCrash("unhandledRejection", reason)
  analyticsReporter.captureException(reason, {
    properties: { source: "unhandledRejection", classification: decision.classification, fatal: decision.isFatal },
  })
  if (!decision.isFatal) {
    logger.warn({ reason: reasonInfo, classification: decision.classification }, decision.logMessage)
    return
  }

  logger.fatal({ reason: reasonInfo, classification: decision.classification }, decision.logMessage)
  void shutdown(1)
})
