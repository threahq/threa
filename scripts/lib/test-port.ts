import { createServer } from "net"

const FIRST_PORT = 11_000
const PORTS_PER_PROCESS = 8
const PROCESS_SLOTS = 2_700

let nextOffset = 0

export async function findTestPort(): Promise<number> {
  const processBase = FIRST_PORT + (process.pid % PROCESS_SLOTS) * PORTS_PER_PROCESS
  while (nextOffset < PORTS_PER_PROCESS) {
    const port = processBase + nextOffset++
    if (await isFree(port)) return port
  }
  throw new Error(`Process ${process.pid} has no free test port left from ${processBase}`)
}

function isFree(port: number): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const probe = createServer()
    probe.once("error", (error: NodeJS.ErrnoException) => {
      if (error.code === "EADDRINUSE") resolve(false)
      else reject(error)
    })
    probe.listen(port, () => probe.close(() => resolve(true)))
  })
}
