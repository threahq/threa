import { expect, test } from "bun:test"
import { createServer } from "net"
import { findTestPort } from "./test-port"

const LINUX_FIRST_OUTGOING_PORT = 32_768

async function portsFromNewProcess(): Promise<number[]> {
  const script = `import { findTestPort } from ${JSON.stringify(`${import.meta.dir}/test-port.ts`)}
    console.log(JSON.stringify([await findTestPort(), await findTestPort()]))`
  const child = Bun.spawn([process.execPath, "-e", script], { stdout: "pipe" })
  return JSON.parse(await new Response(child.stdout).text())
}

test("should give different ports to processes that start together", async () => {
  const ports = (await Promise.all(Array.from({ length: 6 }, portsFromNewProcess))).flat()

  expect(new Set(ports).size).toBe(12)
  expect(Math.max(...ports)).toBeLessThan(LINUX_FIRST_OUTGOING_PORT)
})

test("should skip a port something else is listening on", async () => {
  const next = (await findTestPort()) + 1
  const other = createServer()
  await new Promise<void>((resolve) => {
    other.once("error", () => resolve())
    other.listen(next, resolve)
  })
  try {
    expect(await findTestPort()).toBeGreaterThan(next)
  } finally {
    other.close()
  }
})
