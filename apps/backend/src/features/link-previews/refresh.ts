import type { Pool } from "pg"
import { logger } from "@threahq/backend-common"
import { escapeLikePattern } from "@threahq/record"
import type { WorkspaceIntegrationService } from "../workspace-integrations"
import { LinkPreviewRepository, type LinkPreview } from "./repository"
import type { LinkPreviewService } from "./service"
import * as githubPreview from "./github-preview"
import { parseGitHubUrl, type GitHubUrlMatch } from "./url-utils"

const log = logger.child({ module: "link-preview-refresh" })

export const DEFAULT_REFRESH_DEBOUNCE_MS = 10_000

export interface RefreshLinkPreviewDeps {
  linkPreviewService: LinkPreviewService
  workspaceIntegrationService: WorkspaceIntegrationService
}

export type RefreshLinkPreviewResult =
  | { refreshed: true }
  | { refreshed: false; reason: "not_found" }
  | { refreshed: false; reason: "fetch_empty"; refreshVersion: number }
  | { refreshed: false; reason: "debounced"; retryAfterMs: number; refreshVersion: number }
  | { refreshed: false; reason: "conflict"; refreshVersion: number; fetchedAt: Date | null }
  | { refreshed: false; reason: "not_modified" }

export async function refreshLinkPreview(
  deps: RefreshLinkPreviewDeps,
  params: { workspaceId: string; previewId: string; debounceMs?: number; conditional?: boolean }
): Promise<RefreshLinkPreviewResult> {
  const debounceMs = params.debounceMs ?? DEFAULT_REFRESH_DEBOUNCE_MS
  const preview = await deps.linkPreviewService.getPreviewById(params.workspaceId, params.previewId)
  if (!preview) return { refreshed: false, reason: "not_found" }

  const expectedRefreshVersion = preview.refreshVersion

  if (preview.fetchedAt) {
    const elapsedMs = Date.now() - preview.fetchedAt.getTime()
    if (elapsedMs < debounceMs) {
      log.debug(
        { workspaceId: params.workspaceId, previewId: params.previewId },
        "Skipping preview refresh — debounced"
      )
      return {
        refreshed: false,
        reason: "debounced",
        retryAfterMs: debounceMs - elapsedMs,
        refreshVersion: preview.refreshVersion,
      }
    }
  }

  let etagOverride: { refreshEtag: string | null } | null = null
  if (params.conditional) {
    const gate = await githubPreview.checkGitHubRefreshGate(
      params.workspaceId,
      preview.url,
      preview.refreshEtag,
      deps.workspaceIntegrationService
    )
    if (gate.outcome === "not_modified") {
      await deps.linkPreviewService.recordRefreshCheck(params.workspaceId, params.previewId, expectedRefreshVersion)
      return { refreshed: false, reason: "not_modified" }
    }
    if (gate.outcome === "unavailable") {
      return { refreshed: false, reason: "fetch_empty", refreshVersion: expectedRefreshVersion }
    }
    etagOverride = { refreshEtag: gate.etag }
  }

  const metadata = await githubPreview.fetchGitHubPreview(
    params.workspaceId,
    preview.url,
    deps.workspaceIntegrationService
  )
  if (!metadata) {
    log.debug(
      { workspaceId: params.workspaceId, previewId: params.previewId },
      "Skipping preview refresh — GitHub fetch returned no metadata"
    )
    return { refreshed: false, reason: "fetch_empty", refreshVersion: expectedRefreshVersion }
  }

  const outcome = await deps.linkPreviewService.applyRefreshedMetadata(
    params.workspaceId,
    params.previewId,
    etagOverride ? { ...metadata, ...etagOverride } : metadata,
    {
      expectedRefreshVersion,
    }
  )
  if (!outcome.applied) {
    log.debug(
      { workspaceId: params.workspaceId, previewId: params.previewId },
      "Skipping preview refresh — compare-and-set lost to a concurrent refresh"
    )
    return {
      refreshed: false,
      reason: "conflict",
      refreshVersion: outcome.refreshVersion,
      fetchedAt: outcome.fetchedAt,
    }
  }
  return { refreshed: true }
}

export function githubTargetIdentity(match: GitHubUrlMatch): string | null {
  switch (match.type) {
    case "github_pr":
    case "github_diff":
      return `pull:${match.owner.toLowerCase()}/${match.repo.toLowerCase()}:${match.number}`
    case "github_issue":
      return `issues:${match.owner.toLowerCase()}/${match.repo.toLowerCase()}:${match.number}`
    case "github_comment": {
      const family = match.parentType === "pull_request" ? "pull" : "issues"
      return `${family}:${match.owner.toLowerCase()}/${match.repo.toLowerCase()}:${match.number}`
    }
    default:
      return null
  }
}

export async function findGithubPreviewMatches(
  pool: Pool,
  workspaceId: string,
  normalizedBaseUrls: string[]
): Promise<LinkPreview[]> {
  const identities = new Set<string>()
  for (const base of normalizedBaseUrls) {
    const parsed = parseGitHubUrl(base)
    const identity = parsed ? githubTargetIdentity(parsed) : null
    if (identity) identities.add(identity)
  }
  if (identities.size === 0) return []

  const seen = new Map<string, LinkPreview>()
  for (const base of normalizedBaseUrls) {
    const rows = await LinkPreviewRepository.findByNormalizedUrlPrefix(pool, workspaceId, escapeLikePattern(base))
    for (const row of rows) {
      if (seen.has(row.id)) continue
      const parsed = parseGitHubUrl(row.url)
      const identity = parsed ? githubTargetIdentity(parsed) : null
      if (identity && identities.has(identity)) seen.set(row.id, row)
    }
  }
  return [...seen.values()]
}
