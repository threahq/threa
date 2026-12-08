import { describe, expect, test } from "bun:test"
import { resolve } from "node:path"
import { importBoundaryViolations } from "@threahq/backend-common/import-boundary"

describe("bridge boundary", () => {
  test("imports only the platform package, the shared types, its server dependencies and builtins", () => {
    expect(
      importBoundaryViolations({
        packageRoot: resolve(import.meta.dir, ".."),
        allowedPackages: ["@threahq/backend-common", "@threahq/types", "express", "pg", "zod"],
      })
    ).toEqual([])
  })
})
