import { readFileSync } from "fs"
import { parse as parseYaml } from "yaml"
import { evalConfigFileSchema, type EvalConfigFile } from "./config-types"

export function loadConfigFile(filePath: string): EvalConfigFile {
  let content: string
  try {
    content = readFileSync(filePath, "utf-8")
  } catch (error) {
    throw new Error(
      `Failed to read config file: ${filePath}\n${error instanceof Error ? error.message : String(error)}`
    )
  }

  let parsed: unknown
  try {
    parsed = parseYaml(content)
  } catch (error) {
    throw new Error(
      `Failed to parse YAML in config file: ${filePath}\n${error instanceof Error ? error.message : String(error)}`
    )
  }

  const result = evalConfigFileSchema.safeParse(parsed)
  if (!result.success) {
    const issues = result.error.issues.map((i) => `  - ${i.path.join(".")}: ${i.message}`).join("\n")
    throw new Error(`Invalid config file: ${filePath}\n${issues}`)
  }

  return result.data
}

export function isConfigFilePath(path: string): boolean {
  return path.endsWith(".yaml") || path.endsWith(".yml")
}
