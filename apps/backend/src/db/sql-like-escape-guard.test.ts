import { describe, test, expect } from "bun:test"
import { readFile } from "node:fs/promises"
import { resolve } from "node:path"

const REPO_ROOT = resolve(import.meta.dir, "../../../..")
const SCANNED_GLOBS = [
  "apps/backend/src/**/*.ts",
  "apps/control-plane/src/**/*.ts",
  "packages/backend-common/src/**/*.ts",
]

describe("SQL LIKE ESCAPE clauses survive template-literal cooking", () => {
  test("every ESCAPE clause is spelled with a double backslash in source", async () => {
    const offenders: string[] = []
    for (const globPattern of SCANNED_GLOBS) {
      const glob = new Bun.Glob(globPattern)
      for await (const path of glob.scan({ cwd: REPO_ROOT })) {
        if (path.endsWith(".test.ts")) continue
        const source = await readFile(resolve(REPO_ROOT, path), "utf-8")
        for (const match of source.matchAll(/ESCAPE\s+'/g)) {
          const rest = source.slice(match.index + match[0].length, match.index + match[0].length + 3)
          if (rest !== "\\\\'") {
            offenders.push(`${path}: ESCAPE '${rest}…`)
          }
        }
      }
    }
    expect(offenders).toEqual([])
  })
})
