import { logger, runWithShutdownWatchdog } from "@threahq/backend-common"
import { composeMemory } from "./compose"
import { loadConfig } from "./config"
import { createMemoryDatabasePools } from "./db/pools"
import { createAIParts } from "./main-deps"

const SHUTDOWN_TIMEOUT_MS = 15_000

const config = loadConfig(process.env)
const pools = createMemoryDatabasePools(config.databaseUrl, {
  mainMax: 30,
  enforceRls: config.databaseRls,
  onMissingScope: config.isProduction
    ? (err) => logger.error({ err }, "Workspace database connection checked out without a database scope")
    : undefined,
})
const memory = composeMemory({
  pool: pools.main,
  listenPool: pools.listen,
  migrationPool: pools.owner,
  ai: await createAIParts(config.ai, pools.main),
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
        server.closeAllConnections()
        await new Promise<void>((resolve, reject) =>
          server.close((err) =>
            err && (err as NodeJS.ErrnoException).code !== "ERR_SERVER_NOT_RUNNING" ? reject(err) : resolve()
          )
        )
        await memory.stop()
        await Promise.all(Object.values(pools).map((pool) => pool.end()))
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
