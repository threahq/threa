import express from "express"
import { logger as baseLogger } from "@threahq/agent-runtime/logger"
import { createWebSearchEngines } from "@threahq/agent-runtime/runtime"
import { loadEnclaveConfig } from "./config"
import { createEnclaveKeyPair } from "./keystore"
import { registerWithBackend, revokeWithBackend } from "./register"
import { startHeartbeat } from "./heartbeat"
import { accessLog } from "./access-log"
import { createOpenRouterChat } from "./llm"
import { createBackendCallbacks } from "./agent/backend-callbacks"
import { runEnclaveSession } from "./agent/session-runner"
import { startClaimLoop } from "./claim-loop"

const logger = baseLogger.child({ name: "enclave" })

async function main() {
  const config = loadEnclaveConfig()
  const webSearchEngines = createWebSearchEngines(config.webSearchKeys)
  const keyPair = await createEnclaveKeyPair()
  logger.info({ instanceId: keyPair.instanceId, keyId: keyPair.keyId }, "Enclave EIK generated")

  const app = express()
  app.disable("x-powered-by")
  app.use(accessLog)

  let registered = false
  let intakeStarted = false

  app.get("/healthz", (_req, res) => {
    res.json({ status: "ok" })
  })

  app.get("/readyz", (_req, res) => {
    const ready = registered && intakeStarted
    res.status(ready ? 200 : 503).json({ status: ready ? "ok" : "starting" })
  })

  app.get("/pubkey", (_req, res) => {
    res.json({
      instanceId: keyPair.instanceId,
      keyId: keyPair.keyId,
      publicKey: keyPair.publicKeyBase64,
    })
  })

  app.get("/attestation", (_req, res) => {
    res.json({
      sourceCommitSha: config.sourceCommitSha,
      buildHash: config.buildHash,
    })
  })

  app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    logger.error({ err }, "Enclave request failed")
    res.status(500).json({ error: "Internal Server Error" })
  })

  const server = app.listen(config.port, () => {
    logger.info({ port: config.port }, "Enclave listening")
  })

  for (let attempt = 1; attempt <= 10; attempt++) {
    try {
      await registerWithBackend(config, keyPair)
      registered = true
      break
    } catch (err) {
      if (attempt === 10) {
        logger.warn({ err }, "Initial registration failed after retries; relying on heartbeat re-registration")
      } else {
        await new Promise((resolve) => setTimeout(resolve, 1000))
      }
    }
  }

  const heartbeat = startHeartbeat(config, keyPair, async () => {
    await registerWithBackend(config, keyPair)
    registered = true
  })

  const rawChat = createOpenRouterChat(config)
  const inFlight = new Set<string>()
  const claimLoop = startClaimLoop({
    config,
    keyPair,
    inFlight,
    runSession: (assignment) =>
      runEnclaveSession(
        {
          keyPair,
          rawChat,
          callbacks: createBackendCallbacks(config, assignment.callbackToken),
          toolConfig: { webSearchEngines },
        },
        assignment
      ),
  })
  intakeStarted = true

  const SHUTDOWN_DRAIN_MS = 10_000

  let shuttingDown = false
  const shutdown = async (code: number) => {
    if (shuttingDown) return
    shuttingDown = true
    intakeStarted = false
    logger.info("Enclave shutting down")
    claimLoop.stop()
    heartbeat.stop()
    server.close()

    if (code === 0 && inFlight.size > 0) {
      const deadline = Date.now() + SHUTDOWN_DRAIN_MS
      while (inFlight.size > 0 && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 250))
      }
      if (inFlight.size > 0) {
        logger.warn({ inFlight: inFlight.size }, "Shutting down with sessions still in flight")
      }
    }

    await revokeWithBackend(config, keyPair)
    process.exit(code)
  }

  process.on("SIGTERM", () => shutdown(0))
  process.on("SIGINT", () => shutdown(0))
  process.on("uncaughtException", (err) => {
    logger.fatal({ err }, "Uncaught exception")
    void shutdown(1)
  })
  process.on("unhandledRejection", (reason) => {
    logger.fatal({ reason }, "Unhandled rejection")
    void shutdown(1)
  })
}

await main()
