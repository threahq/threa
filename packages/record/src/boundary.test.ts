import { describe, expect, test } from "bun:test"
import { resolve } from "node:path"
import { importBoundaryViolations } from "@threahq/backend-common/import-boundary"

// The record contract runs inside hosts that are not Threa, so its source may reach only the
// platform, the shared types, the Postgres driver and node builtins.
describe("record package boundary", () => {
  test("imports only backend-common, types, pg and builtins", () => {
    expect(
      importBoundaryViolations({
        packageRoot: resolve(import.meta.dir, ".."),
        allowedPackages: ["@threahq/backend-common", "@threahq/types", "pg"],
      })
    ).toEqual([])
  })
})
