import { describe, expect, test } from "bun:test"
import { errorStatusResponseAllowlist } from "../threa-plugin.js"
import { countViolations, ratchetOffences } from "../lib/ratchet"

const SCANNED_GLOBS = [
  "apps/backend/src/**/*.ts",
  "apps/control-plane/src/**/*.ts",
  "apps/memory/src/**/*.ts",
  "apps/bridge/src/**/*.ts",
  "packages/backend-common/src/**/*.ts",
  "packages/memory/src/**/*.ts",
  "packages/record/src/**/*.ts",
]

describe("error responses are thrown as HttpError, not written with a body", () => {
  test("no server file writes an error status with a body beyond the recorded ratchet", async () => {
    const found = await countViolations({
      engine: "eslint",
      rule: "threa/no-error-status-response",
      globs: SCANNED_GLOBS,
      ignores: ["**/*.test.ts"],
      allowInlineConfig: false,
    })
    const offences = ratchetOffences(found, errorStatusResponseAllowlist)

    expect(
      offences,
      `Error responses written with a body moved off their recorded baseline.\n\n` +
        `Went UP, or a file appeared: throw new HttpError(message, { status, code }) and let the shared ` +
        `error handler format it (INV-32). A protocol-mandated body takes an "INV-32-allow: <reason>" ` +
        `comment on the line before; eslint-disable does not count here.\n\n` +
        `Went DOWN: lower the number in errorStatusResponseAllowlist ` +
        `(eslint/allowlists/no-error-status-response.js), or delete the entry.\n\n${offences.join("\n")}`
    ).toEqual([])
  }, 120_000)
})
