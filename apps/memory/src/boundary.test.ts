import { describe, expect, test } from "bun:test"
import { resolve } from "node:path"
import { importBoundaryViolations } from "@threahq/backend-common/import-boundary"

describe("memory service boundary", () => {
  test("imports only the platform, record and memory packages, its server dependencies and builtins", () => {
    expect(
      importBoundaryViolations({
        packageRoot: resolve(import.meta.dir, ".."),
        allowedPackages: [
          "@threahq/backend-common",
          "@threahq/record",
          "@threahq/memory",
          "@threahq/agent-runtime",
          "@threahq/types",
          "@threahq/prosemirror",
          "express",
          "pg",
          "zod",
        ],
      })
    ).toEqual([])
  })
})
