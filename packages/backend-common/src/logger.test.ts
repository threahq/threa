import { expect, test } from "bun:test"
import { Writable } from "node:stream"
import { addLogDestination, logger } from "./logger"

test("every log line carries the Google Cloud severity for its level next to pino's numeric level", () => {
  const lines: { level: number; severity: string; msg: string }[] = []
  addLogDestination({
    level: "trace",
    stream: new Writable({
      write(chunk, _encoding, done) {
        lines.push(JSON.parse(String(chunk)))
        done()
      },
    }),
  })
  const probe = logger.child({ probe: "gcp-severity" })
  probe.debug("synthetic debug")
  probe.info("synthetic info")
  probe.warn("synthetic warn")
  probe.error("synthetic error")
  probe.fatal("synthetic fatal")

  expect(lines.map(({ level, severity }) => [level, severity])).toEqual([
    [20, "DEBUG"],
    [30, "INFO"],
    [40, "WARNING"],
    [50, "ERROR"],
    [60, "CRITICAL"],
  ])
})
