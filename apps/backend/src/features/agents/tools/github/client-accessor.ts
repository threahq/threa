import {
  classifyGithubError,
  type GitHubClient,
  type GitHubErrorCode,
  type WorkspaceIntegrationService,
} from "../../../workspace-integrations"
import { logger } from "../../../../lib/logger"
import type { AgentToolResult } from "../../runtime"
import type { GitHubToolDeps } from "./deps"

export interface GitHubToolError {
  error: string
  code: "GITHUB_NOT_CONNECTED" | GitHubErrorCode
}

export async function withGithubClient<T>(
  deps: GitHubToolDeps,
  owner: string | undefined,
  fn: (client: GitHubClient) => Promise<T>
): Promise<T | GitHubToolError> {
  try {
    const client = await deps.getClient(owner)
    if (!client) {
      return {
        error:
          "GitHub is not connected for this workspace, or the installation has hit its API rate limit. Ask a workspace admin to connect GitHub from workspace settings.",
        code: "GITHUB_NOT_CONNECTED",
      }
    }
    return await fn(client)
  } catch (err) {
    return mapGithubError(err, deps)
  }
}

/**
 * Memoize `WorkspaceIntegrationService.getGithubClient` per repository owner for the
 * lifetime of a single agent turn so chained GitHub tool calls against the same owner
 * share one DB fetch and (possibly) one token refresh. Different owners resolve
 * independently because owner-aware routing can pick a different installation. A
 * rejection clears only that owner's entry so a later call gets a fresh attempt
 * instead of inheriting a transient failure.
 *
 * Agent tools opt into the unauthenticated fallback: when the workspace has no GitHub
 * integration, the tools still work against public/open-source repositories instead of
 * reporting GITHUB_NOT_CONNECTED.
 */
export function createMemoizedGithubClient(
  service: WorkspaceIntegrationService,
  workspaceId: string
): (owner?: string) => Promise<GitHubClient | null> {
  const cache = new Map<string, Promise<GitHubClient | null>>()
  return async (owner?: string) => {
    const key = owner?.toLowerCase() ?? ""
    let pending = cache.get(key)
    if (pending === undefined) {
      pending = service.getGithubClient(
        workspaceId,
        owner ? { repoOwner: owner, allowUnauthenticatedFallback: true } : { allowUnauthenticatedFallback: true }
      )
      cache.set(key, pending)
    }
    try {
      return await pending
    } catch (err) {
      cache.delete(key)
      throw err
    }
  }
}

export function toToolResult(result: unknown): AgentToolResult {
  return { output: JSON.stringify(result) }
}

const GITHUB_ERROR_MESSAGES: Record<GitHubErrorCode, string> = {
  GITHUB_NOT_FOUND: "GitHub resource not found",
  GITHUB_FORBIDDEN: "GitHub denied the request. The installation may lack permission for this resource.",
  GITHUB_RATE_LIMITED: "GitHub API rate limit exceeded. Try again later.",
  GITHUB_REQUEST_FAILED: "GitHub request failed",
}

function mapGithubError(err: unknown, deps: GitHubToolDeps): GitHubToolError {
  const code = classifyGithubError(err)
  if (code === "GITHUB_FORBIDDEN") {
    logger.warn({ err, workspaceId: deps.workspaceId }, "GitHub API forbidden or auth failed")
  }
  if (code !== "GITHUB_REQUEST_FAILED") return { error: GITHUB_ERROR_MESSAGES[code], code }
  logger.error({ err, workspaceId: deps.workspaceId }, "GitHub tool request failed")
  const message = err instanceof Error ? err.message : "Unknown error"
  return { error: `${GITHUB_ERROR_MESSAGES[code]}: ${message}`, code }
}

export function isGitHubToolError(value: unknown): value is GitHubToolError {
  return (
    !!value &&
    typeof value === "object" &&
    "error" in value &&
    "code" in value &&
    typeof (value as GitHubToolError).code === "string" &&
    (value as GitHubToolError).code.startsWith("GITHUB_")
  )
}
