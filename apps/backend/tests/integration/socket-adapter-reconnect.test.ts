import { afterAll, beforeAll, expect, test } from "bun:test"
import { createServer } from "http"
import type { Pool } from "pg"
import { Server } from "socket.io"
import { createAdapter } from "@socket.io/postgres-adapter"
import { createDatabasePools, type DatabasePools } from "@threahq/backend-common"
import { setupTestDatabase } from "./setup"

const CHANNEL_PREFIX = `socket-adapter-reconnect-${process.pid}`

let pool: Pool
let pools: DatabasePools

beforeAll(async () => {
  pool = await setupTestDatabase()
  pools = createDatabasePools(pool.options.connectionString!, {
    mainMax: 1,
    listenMax: 12,
    realtimeMax: 1,
    enforceRls: false,
  })
})

afterAll(async () => {
  const connectionNeverReturnedByAdapter = pools.listen
  void connectionNeverReturnedByAdapter.end()
  await Promise.all([pool, pools.main, pools.realtime, pools.owner].map((each) => each.end()))
})

async function deliver(from: Server, to: Server, message: string): Promise<void> {
  const received = new Promise<void>((resolve) => {
    to.on("ping", (arrived: string) => {
      if (arrived === message) resolve()
    })
  })
  const sending = setInterval(() => from.serverSideEmit("ping", message), 100)
  try {
    await Promise.race([
      received,
      Bun.sleep(15_000).then(() => {
        throw new Error(`"${message}" never arrived`)
      }),
    ])
  } finally {
    clearInterval(sending)
  }
}

async function deliverBothWays([a, b]: [Server, Server], message: string): Promise<void> {
  await Promise.all([deliver(a, b, message), deliver(b, a, message)])
}

test("should deliver between servers again after Postgres drops the socket listeners", async () => {
  const servers: [Server, Server] = [new Server(createServer()), new Server(createServer())]
  try {
    for (const server of servers) server.adapter(createAdapter(pools.listen, { channelPrefix: CHANNEL_PREFIX }))
    await deliverBothWays(servers, "before the drop")

    const dropped = await pool.query(
      "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = current_database() AND query = $1",
      [`LISTEN "${CHANNEL_PREFIX}#/"`]
    )
    expect(dropped.rowCount).toBe(2)

    await deliverBothWays(servers, "after the drop")
  } finally {
    await Promise.all(servers.map((server) => server.close()))
  }
})
