import { readdirSync, readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"

const canonicalUrl = new URL("../../../../docs/public-api/openapi.json", import.meta.url)
const versionsDirUrl = new URL("../../../../docs/public-api/versions/", import.meta.url)

export function listApiVersions(): string[] {
  return readdirSync(fileURLToPath(versionsDirUrl))
    .filter((f) => f.endsWith(".json"))
    .map((f) => f.replace(/\.json$/, ""))
    .sort((a, b) => (a < b ? 1 : -1))
}

export function currentApiVersion(): string {
  return JSON.parse(readFileSync(fileURLToPath(canonicalUrl), "utf8")).info.version
}

export function readApiVersionSpecText(version: string): string {
  return readFileSync(fileURLToPath(new URL(`${version}.json`, versionsDirUrl)), "utf8")
}

export function readApiVersionSpec(version: string): Record<string, unknown> {
  return JSON.parse(readApiVersionSpecText(version))
}
