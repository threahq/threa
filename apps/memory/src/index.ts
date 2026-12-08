import { createDatabasePool, logger, runWithShutdownWatchdog } from "@threahq/backend-common"
import { composeMemory } from "./compose"
import { loadConfig } from "./config"
import { createAIParts } from "./main-deps"

const SHUTDOWN_TIMEOUT_MS = 15_000

const config = loadConfig(process.env)
const pool = createDatabasePool(config.databaseUrl)
const listenPool = createDatabasePool(config.databaseUrl, { max: 2, idleTimeoutMillis: 60000 })
const memory = composeMemory({
  pool,
  listenPool,
  ai: await createAIParts(config.ai, pool),
  connect: config.connect,
})

await memory.start()
const server = memory.app.listen(config.port, () => {
  logger.info({ port: config.port }, "Memory service listening")
})

let isShuttingDown = false
async function shutdown(code: number) {
  if (isShuttingDown) return
  isShuttingDown = true
  let exitCode = code
  await runWithShutdownWatchdog({
    timeoutMs: SHUTDOWN_TIMEOUT_MS,
    shutdown: async () => {
      try {
        // An idle keep-alive connection otherwise holds `close` open indefinitely. Under Bun this also stops the
        // listener, so `close` reports ERR_SERVER_NOT_RUNNING: the listener is down either way.
        server.closeAllConnections()
        await new Promise<void>((resolve, reject) =>
          server.close((err) =>
            err && (err as NodeJS.ErrnoException).code !== "ERR_SERVER_NOT_RUNNING" ? reject(err) : resolve()
          )
        )
        await memory.stop()
        await listenPool.end()
        await pool.end()
      } catch (err) {
        logger.error({ err }, "Memory service shutdown failed")
        exitCode = 1
      }
    },
    onComplete: () => process.exit(exitCode),
    onTimeout: () => {
      logger.fatal({ timeoutMs: SHUTDOWN_TIMEOUT_MS }, "Memory service shutdown timed out, forcing exit")
      process.exit(1)
    },
  })
}

process.on("SIGTERM", () => shutdown(0))
process.on("SIGINT", () => shutdown(0))
process.on("SIGHUP", () => shutdown(0))

process.on("uncaughtException", (err) => {
  logger.fatal({ err }, "Uncaught exception in memory service")
  void shutdown(1)
})

process.on("unhandledRejection", (reason) => {
  logger.fatal({ reason }, "Unhandled rejection in memory service")
  void shutdown(1)
})
