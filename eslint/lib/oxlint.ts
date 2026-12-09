import path from "node:path"
import { fileURLToPath } from "node:url"

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..")

export const OXLINT_JS_PLUGINS = [
  { name: "threa", specifier: fileURLToPath(new URL("../threa-plugin.js", import.meta.url)) },
  { name: "eslint-compat", specifier: fileURLToPath(new URL("../oxlint-compat-plugin.js", import.meta.url)) },
]

export interface OxlintDiagnostic {
  file: string
  rule: string | null
  severity: string
}

export interface OxlintFixtureCase {
  source: string
  rule?: string | null
  severity?: "warning"
}

function oxlintRuleName(code: string | undefined): string | null {
  return code?.replace(/^([^()]+)\(([^)]+)\)$/, "$1/$2").replace(/^eslint\//, "") ?? null
}

export function runOxlint(
  configPath: string,
  files: string[],
  cwd: string
): { exitCode: number; diagnostics: OxlintDiagnostic[] } {
  const result = Bun.spawnSync(
    [
      process.execPath,
      path.join(REPO_ROOT, "node_modules/oxlint/bin/oxlint"),
      "--threads=1",
      "--format=json",
      "--config",
      configPath,
      ...files,
    ],
    { cwd, stdout: "pipe", stderr: "pipe" }
  )
  const stdout = result.stdout.toString()
  let output: { diagnostics: Array<{ filename: string; code?: string; severity: string }> }
  try {
    output = JSON.parse(stdout)
  } catch {
    throw new Error(`oxlint exited ${result.exitCode} without JSON output:\n${result.stderr.toString()}\n${stdout}`)
  }
  return {
    exitCode: result.exitCode,
    diagnostics: output.diagnostics.map(({ filename, code, severity }) => ({
      file: path.resolve(cwd, filename),
      rule: oxlintRuleName(code),
      severity,
    })),
  }
}
