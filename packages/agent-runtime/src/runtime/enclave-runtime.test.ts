import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { dirname, join, relative } from "node:path"

const SRC = join(import.meta.dir, "..")
const PROVIDER_LAYER = join(SRC, "ai", "ai.ts")
const PROVIDER_PACKAGES = new Set(["@openrouter/ai-sdk-provider", "@ai-sdk/anthropic", "@ai-sdk/openai"])
const KNOWN_PROVIDER_LAYER_IMPORTERS = ["runtime/agent-runtime.ts"]

function providerEdges(entry: string): { providerLayerImporters: string[]; providerPackageImporters: string[] } {
  const transpiler = new Bun.Transpiler({ loader: "ts" })
  const seen = new Set([entry])
  const queue = [entry]
  const providerLayerImporters: string[] = []
  const providerPackageImporters: string[] = []
  while (queue.length > 0) {
    const file = queue.shift()!
    for (const { path } of transpiler.scanImports(readFileSync(file, "utf8"))) {
      if (PROVIDER_PACKAGES.has(path)) providerPackageImporters.push(`${relative(SRC, file)} -> ${path}`)
      if (!path.startsWith(".")) continue
      const resolved = Bun.resolveSync(path, dirname(file))
      if (resolved === PROVIDER_LAYER) {
        providerLayerImporters.push(relative(SRC, file))
        continue
      }
      if (seen.has(resolved)) continue
      seen.add(resolved)
      queue.push(resolved)
    }
  }
  return { providerLayerImporters: providerLayerImporters.sort(), providerPackageImporters }
}

describe("enclave runtime barrel", () => {
  test("should reach the AI provider layer through no new runtime import when walking the barrel's transitive imports", () => {
    expect(providerEdges(join(import.meta.dir, "enclave-runtime.ts"))).toEqual({
      providerLayerImporters: KNOWN_PROVIDER_LAYER_IMPORTERS,
      providerPackageImporters: [],
    })
  })
})
