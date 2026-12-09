import { startFakeCfServer } from "../../apps/backend/scripts/calls-spike/fake-cf-server"

const port = Number(process.env.FAKE_CF_PORT)
if (!port) {
  throw new Error("FAKE_CF_PORT must be set for the calls e2e fake-CF server")
}

const server = startFakeCfServer(port, { negotiationless: true })
console.log(`[fake-cf] listening on ${server.url} (negotiationless)`)

const shutdown = () => {
  server.stop()
  process.exit(0)
}
process.on("SIGTERM", shutdown)
process.on("SIGINT", shutdown)
