import { afterAll, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { packageScopeProblems } from "./check-package-scopes"

const root = mkdtempSync(join(tmpdir(), "check-package-scopes-"))
afterAll(() => rmSync(root, { recursive: true, force: true }))

function write(path: string, content: string | object): void {
  mkdirSync(dirname(join(root, path)), { recursive: true })
  writeFileSync(join(root, path), typeof content === "string" ? content : JSON.stringify(content))
}

const published = ["base", "good", "private-listed", "bad-dep", "bad-import", "undeclared", "cli"]

describe("packageScopeProblems", () => {
  test("should flag a listed package that is private, depends on or imports an unpublished or undeclared package", async () => {
    write(
      ".github/workflows/publish-npm.yml",
      `on:\n  workflow_dispatch:\n    inputs:\n      package:\n        options:\n${published.map((dir) => `          - ${dir}\n`).join("")}`
    )
    write("packages/types/package.json", { name: "@threahq/types", private: true })
    write("apps/stray/package.json", { name: "@threahq/stray" })
    write("packages/cli/package.json", { name: "@threa/cli" })
    write("extensions/base/package.json", { name: "@threahq/base" })
    write("extensions/base/src/index.ts", 'export * from "@threahq/base/sub"\n')
    write("extensions/good/package.json", {
      name: "@threahq/good",
      dependencies: { "@threahq/base": "file:../base" },
      devDependencies: { "@threahq/types": "workspace:*" },
    })
    write("extensions/good/src/index.ts", 'import type { A } from "@threahq/base"\nexport type B = A\n')
    write("extensions/good/src/index.test.ts", 'import { T } from "@threahq/types"\n')
    write("extensions/private-listed/package.json", { name: "@threahq/private-listed", private: true })
    write("extensions/bad-dep/package.json", {
      name: "@threahq/bad-dep",
      peerDependencies: { "@threahq/types": "workspace:*" },
    })
    write("extensions/bad-import/package.json", { name: "@threahq/bad-import" })
    write("extensions/bad-import/src/types.ts", 'import type { T } from "@threahq/types"\nexport type U = T\n')
    write("extensions/undeclared/package.json", {
      name: "@threahq/undeclared",
      devDependencies: { "@threahq/base": "file:../base" },
    })
    write("extensions/undeclared/src/lazy.ts", 'export const load = () => import("@threahq/base")\n')

    expect(await packageScopeProblems(root)).toEqual({
      problems: [
        'apps/stray/package.json (@threahq/stray) is publishable but publish-npm.yml cannot ship it — add "private": true',
        "extensions/bad-dep/package.json (@threahq/bad-dep) depends on @threahq/types, which is not published to npm",
        "extensions/bad-import/src/types.ts imports @threahq/types, which is not published to npm",
        'extensions/private-listed/package.json (@threahq/private-listed) is listed in publish-npm.yml but marked "private": true',
        "extensions/undeclared/src/lazy.ts imports @threahq/base, which @threahq/undeclared does not declare in dependencies or peerDependencies",
        "packages/cli/package.json (@threa/cli) publishes under a scope we do not own — rename it to @threahq/*",
      ],
      summary: "9 packages: 7 publishable under @threahq/, rest private",
    })
  })
})
