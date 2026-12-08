import { describe, expect, test } from "bun:test"
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"

const STDOUT_WRITE = /\bconsole\.(?:log|info|debug|dir|table|trace)\s*\(|\bprocess\.stdout\.write\s*\(/

describe("MCP stdout discipline", () => {
  test("should write nothing to stdout when the connector code logs", () => {
    const writers = readdirSync(import.meta.dir)
      .filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts"))
      .flatMap((file) =>
        readFileSync(join(import.meta.dir, file), "utf8")
          .split("\n")
          .flatMap((line, index) => (STDOUT_WRITE.test(line) ? [`${file}:${index + 1}: ${line.trim()}`] : []))
      )

    expect(writers).toEqual([])
  })
})
