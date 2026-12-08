import { createDatabasePool, logger, runWithShutdownWatchdog } from "@threahq/backend-common"
import { composeBridge } from "./compose"
import { loadConfig } from "./config"
import { MemoryIngestClient } from "./target/memory-ingest-client"

const SHUTDOWN_TIMEOUT_MS = 15_000

const config = loadConfig(process.env)
const pool = createDatabasePool(config.databaseUrl)
const bridge = composeBridge({
  pool,
  slack: config.slack,
  channelAllowlist: config.channelAllowlist,
  target: new MemoryIngestClient(config.memory),
  publicUrl: config.publicUrl,
  memoryPublicUrl: config.memory.publicUrl,
})

await bridge.start()
const server = bridge.app.listen(config.port, () => {
  logger.info({ port: config.port }, "Bridge listening")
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
        await bridge.stop()
        await pool.end()
      } catch (err) {
        logger.error({ err }, "Bridge shutdown failed")
        exitCode = 1
      }
    },
    onComplete: () => process.exit(exitCode),
    onTimeout: () => {
      logger.fatal({ timeoutMs: SHUTDOWN_TIMEOUT_MS }, "Bridge shutdown timed out, forcing exit")
      process.exit(1)
    },
  })
}

process.on("SIGTERM", () => shutdown(0))
process.on("SIGINT", () => shutdown(0))
process.on("SIGHUP", () => shutdown(0))

process.on("uncaughtException", (err) => {
  logger.fatal({ err }, "Uncaught exception in bridge")
  void shutdown(1)
})

process.on("unhandledRejection", (reason) => {
  logger.fatal({ reason }, "Unhandled rejection in bridge")
  void shutdown(1)
})
