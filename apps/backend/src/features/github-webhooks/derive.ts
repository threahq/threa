import { normalizeUrl } from "../link-previews"

interface DeriveInput {
  eventType: string
  repositoryFullName: string | null
  payload: Record<string, unknown>
}

function isRepoFullName(value: string): boolean {
  return /^[^/\s]+\/[^/\s]+$/.test(value)
}

function toPositiveInt(value: unknown): number | null {
  let n = NaN
  if (typeof value === "number") n = value
  else if (typeof value === "string") n = Number.parseInt(value, 10)
  return Number.isInteger(n) && n > 0 ? n : null
}

function readNumber(container: unknown, key: string): number | null {
  if (container === null || typeof container !== "object") return null
  return toPositiveInt((container as Record<string, unknown>)[key])
}

export function deriveGithubTargetUrls(input: DeriveInput): string[] {
  if (!input.repositoryFullName || !isRepoFullName(input.repositoryFullName)) return []
  const repo = input.repositoryFullName

  switch (input.eventType) {
    case "pull_request":
    case "pull_request_review": {
      const number = readNumber(input.payload.pull_request, "number") ?? toPositiveInt(input.payload.number)
      if (!number) return []
      return [normalizeUrl(`https://github.com/${repo}/pull/${number}`)]
    }
    case "issues": {
      const number = readNumber(input.payload.issue, "number") ?? toPositiveInt(input.payload.number)
      if (!number) return []
      return [normalizeUrl(`https://github.com/${repo}/issues/${number}`)]
    }
    default:
      return []
  }
}
