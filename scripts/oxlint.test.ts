import { describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import config, { appOverrides } from "../oxlint.config"
import { exemptionBlock } from "../eslint/threa-plugin.js"
import { REPO_ROOT, runOxlint, type OxlintFixtureCase } from "../eslint/lib/oxlint"

const FIXTURE_DIR = path.join(REPO_ROOT, "scripts/oxlint-fixtures")

const EXEMPTED: Record<string, OxlintFixtureCase> = {
  "apps/frontend/src/components/Exempted.tsx": {
    source: "export function View() { return <button onClick={() => navigate('/x')}>go</button> }",
  },
}
const exemptionOverrides = appOverrides("frontend", [
  exemptionBlock(["src/components/Exempted.tsx"], ["threa/no-button-navigation"]),
])

async function loadFixtureCases(): Promise<Record<string, OxlintFixtureCase>> {
  const cases: Record<string, OxlintFixtureCase> = { ...EXEMPTED }
  const owners: Record<string, string> = {}
  for (const name of [...new Bun.Glob("*.ts").scanSync({ cwd: FIXTURE_DIR })].sort()) {
    const module = (await import(path.join(FIXTURE_DIR, name))) as { default: Record<string, OxlintFixtureCase> }
    for (const [file, item] of Object.entries(module.default)) {
      if (file in cases) throw new Error(`${name} and ${owners[file] ?? "oxlint.test.ts"} both define ${file}`)
      cases[file] = item
      owners[file] = name
    }
  }
  return cases
}

describe("oxlint.config.ts", () => {
  test("should enforce migrated app protections and preserve accepted exceptions", async () => {
    const cases = await loadFixtureCases()
    const fixtureRoot = await mkdtemp(path.join(tmpdir(), "threa-oxlint-"))
    try {
      for (const [relative, item] of Object.entries(cases)) {
        const target = path.join(fixtureRoot, relative)
        await mkdir(path.dirname(target), { recursive: true })
        await Bun.write(target, item.source)
      }

      const configPath = path.join(fixtureRoot, "oxlint.config.json")
      await writeFile(
        configPath,
        JSON.stringify({ ...config, overrides: [...config.overrides, ...exemptionOverrides] })
      )
      const files = Object.keys(cases).map((relative) => path.join(fixtureRoot, relative))
      const { exitCode, diagnostics } = runOxlint(configPath, files, fixtureRoot)
      const actual: Record<string, Array<{ rule: string | null; severity: string }>> = {}
      for (const { file, rule, severity } of diagnostics) {
        const relative = path.relative(fixtureRoot, file).replaceAll(path.sep, "/")
        const messages = (actual[relative] ??= [])
        messages.push({ rule, severity })
      }
      const expected = Object.fromEntries(
        Object.entries(cases).flatMap(([file, item]) =>
          item.rule !== undefined ? [[file, [{ rule: item.rule, severity: item.severity ?? "error" }]]] : []
        )
      )
      expect({ exitCode, diagnostics: actual }).toEqual({ exitCode: 1, diagnostics: expected })
    } finally {
      await rm(fixtureRoot, { recursive: true, force: true })
    }
  })

  test("refuses an app config entry whose keys oxlint would drop", () => {
    const convert = (entry: Record<string, unknown>) => () => appOverrides("frontend", [entry])

    expect(
      convert({ files: ["src/**/*.ts"], ignores: ["src/lib/dates.ts"], rules: { "no-console": "error" } })
    ).toThrow("apps/frontend/eslint.config.js entry 0 cannot be converted to an oxlint override: oxlint drops ignores")
    expect(convert({ ignores: ["dist/**"] })).toThrow("oxlint drops ignores")
    expect(convert({ files: ["src/**/*.ts"], rules: { "no-console": "error" } })).not.toThrow()
  })

  test("exemptionBlock turns rules off for named files and refuses an empty exemption", () => {
    expect(exemptionBlock(["src/lib/dates.ts"], ["threa/no-button-navigation", "no-restricted-imports"])).toEqual({
      files: ["src/lib/dates.ts"],
      rules: { "threa/no-button-navigation": "off", "no-restricted-imports": "off" },
    })
    expect(() => exemptionBlock([], ["threa/no-button-navigation"])).toThrow("delete the block")
  })
})
