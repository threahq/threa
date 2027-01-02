import currentApiSpecText from "../../../../docs/public-api/openapi.json?raw"

export { default as apiChangelog } from "../../../../docs/public-api/CHANGELOG.md?raw"
export { currentApiSpecText }

const versionFiles = import.meta.glob<string>("../../../../docs/public-api/versions/*.json", {
  query: "?raw",
  import: "default",
  eager: true,
})

const specTextByVersion = new Map(
  Object.entries(versionFiles).map(([path, text]) => [path.replace(/^.*\/|\.json$/g, ""), text])
)

export const currentApiSpec = JSON.parse(currentApiSpecText)

export function currentApiVersion(): string {
  return currentApiSpec.info.version
}

export function listApiVersions(): string[] {
  return [...specTextByVersion.keys()].sort((a, b) => (a < b ? 1 : -1))
}

export function readApiVersionSpecText(version: string): string {
  const text = specTextByVersion.get(version)
  if (text === undefined) throw new Error(`No API spec for version ${version}`)
  return text
}

export function readApiVersionSpec(version: string): Record<string, unknown> {
  return JSON.parse(readApiVersionSpecText(version))
}
