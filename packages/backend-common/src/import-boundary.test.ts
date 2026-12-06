import { describe, expect, test } from "bun:test"
import { join } from "node:path"
import { importSpecifiers, importViolation, type ImportBoundary } from "./import-boundary"

const packageRoot = "/repo/packages/record"
const boundary: ImportBoundary = { packageRoot, allowedPackages: ["@threahq/backend-common", "@threahq/types", "pg"] }
const file = join(packageRoot, "src", "streams.ts")

describe("import boundary", () => {
  test.each([
    ["../../../apps/backend/src/db", "resolves outside packages/record"],
    ["@threahq/agent-runtime", "is not an allowed dependency"],
    ["squid", "is not an allowed dependency"],
  ])("rejects %p", (specifier, reason) => {
    expect(importViolation(boundary, file, specifier)).toBe(reason)
  })

  test.each([
    ["a comment inside a multi-line import", 'import {\n  // c\n  x,\n} from "../../../apps/x"', ["../../../apps/x"]],
    ["a block comment inside braces", 'import { /* c */ x } from "squid"', ["squid"]],
    ["an import after another statement on its line", 'const a = 1; import { b } from "squid"', ["squid"]],
    ["a multi-line import", 'import {\n  type B,\n  b,\n} from "zod"', ["zod"]],
    ["a named import", "import { a } from 'pg'", ["pg"]],
    ["a type-only import", 'import type { A } from "@threahq/types"', ["@threahq/types"]],
    ["a named re-export", 'export { x } from "squid"', ["squid"]],
    ["a star re-export", 'export * from "node:fs"', ["node:fs"]],
    ["a side-effect import", 'import "node:path"', ["node:path"]],
    ["a require call", 'const c = require("node:url")', ["node:url"]],
    ["a dynamic import in double quotes", 'const b = await import("node:os")', ["node:os"]],
    ["a dynamic import in single quotes", "const b = await import('node:os')", ["node:os"]],
    ["a dynamic import in backticks", "const d = await import(`node:module`)", ["node:module"]],
    [
      "imports around a regex literal and a template substitution",
      'import { a } from "pg"\nconst re = /["`]/\nconst t = `${a ? `x` : "y"} done`\nimport "zod"',
      ["pg", "zod"],
    ],
    ["prose in a template string", 'const PROMPT = `Quote what came from "squid" in the thread`', []],
    [
      "prose in a template string that starts a line with import",
      'const PROMPT = `Read this:\nimport { x } from "squid" is how you would write it`',
      [],
    ],
    [
      "prose in comments and strings",
      [
        "  * Also clears the message from `secondary_message_ids` if it was there",
        'const PROMPT = `Quote what the user wrote from "the thread" and import "nothing"`',
        "// the memo came from `streamIds`",
        '/* import { x } from "squid" */',
        'const glob = "src/**/*.ts"',
      ].join("\n"),
      [],
    ],
  ])("reads %s", (_shape, source, expected) => {
    expect(importSpecifiers(source)).toEqual(expected)
  })

  test.each([
    "./streams",
    "@threahq/backend-common",
    "@threahq/backend-common/text-search-config",
    "@threahq/types",
    "pg",
    "node:fs",
    "bun:test",
  ])("accepts %p", (specifier) => {
    expect(importViolation(boundary, file, specifier)).toBeNull()
  })
})
