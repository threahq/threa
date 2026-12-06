import { describe, expect, test } from "bun:test"
import { resolve } from "node:path"
import { importBoundaryViolations } from "@threahq/backend-common/import-boundary"

// The engine runs inside hosts that are not Threa: every Threa concern reaches it through MemoryHost.
describe("memory package boundary", () => {
  test("imports only the platform packages, record, its third-party dependencies and builtins", () => {
    expect(
      importBoundaryViolations({
        packageRoot: resolve(import.meta.dir, ".."),
        allowedPackages: [
          "@threahq/backend-common",
          "@threahq/record",
          "@threahq/agent-runtime",
          "@threahq/types",
          "@threahq/prosemirror",
          "pg",
          "zod",
          "ai",
          "ulid",
        ],
      })
    ).toEqual([])
  })
})
