export type GitHubErrorCode = "GITHUB_NOT_FOUND" | "GITHUB_FORBIDDEN" | "GITHUB_RATE_LIMITED" | "GITHUB_REQUEST_FAILED"

export function getGithubErrorStatus(error: unknown): number | null {
  if (!error || typeof error !== "object") return null
  const status = (error as { status?: unknown }).status
  return typeof status === "number" ? status : null
}

export function getGithubOAuthErrorCode(error: unknown): string | null {
  if (!error || typeof error !== "object") return null
  const code = (error as { response?: { data?: { error?: unknown } } }).response?.data?.error
  return typeof code === "string" ? code : null
}

export function classifyGithubError(error: unknown): GitHubErrorCode {
  const status = getGithubErrorStatus(error)
  if (status === 404) return "GITHUB_NOT_FOUND"
  if (status === 403 || status === 401) return "GITHUB_FORBIDDEN"
  if (status === 429 || (status === null && isRateLimitError(error))) return "GITHUB_RATE_LIMITED"
  return "GITHUB_REQUEST_FAILED"
}

function isRateLimitError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false
  const message = (error as { message?: unknown }).message
  return typeof message === "string" && /rate limit/i.test(message)
}
