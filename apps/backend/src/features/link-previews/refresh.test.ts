import { afterEach, describe, expect, mock, spyOn, test } from "bun:test"
import type { Pool } from "pg"
import { findGithubPreviewMatches, githubTargetIdentity, refreshLinkPreview } from "./refresh"
import { LinkPreviewRepository, type LinkPreview } from "./repository"
import * as githubPreview from "./github-preview"
import { parseGitHubUrl } from "./url-utils"
import type { LinkPreviewService } from "./service"
import type { WorkspaceIntegrationService } from "../workspace-integrations"
import type { UpdateLinkPreviewParams } from "./repository"

const WORKSPACE_ID = "ws_1"
const fakePool = {} as unknown as Pool

function makeRow(overrides: Partial<LinkPreview> = {}): LinkPreview {
  return {
    id: "lp_pr",
    workspaceId: WORKSPACE_ID,
    url: "https://github.com/acme/widgets/pull/42",
    normalizedUrl: "https://github.com/acme/widgets/pull/42",
    title: "PR #42",
    description: null,
    imageUrl: null,
    faviconUrl: null,
    siteName: "GitHub",
    contentType: "website",
    status: "completed",
    previewType: "github_pr",
    previewData: null,
    targetWorkspaceId: null,
    targetStreamId: null,
    targetMessageId: null,
    targetMemoId: null,
    targetConversationId: null,
    targetDelegationId: null,
    fetchedAt: null,
    refreshVersion: 0,
    refreshEtag: null,
    expiresAt: null,
    createdAt: new Date(),
    ...overrides,
  }
}

const REFRESHED_METADATA: UpdateLinkPreviewParams = { status: "completed", title: "PR #42: updated" }

afterEach(() => {
  mock.restore()
})

describe("githubTargetIdentity", () => {
  test("PR, its diff, and its PR-comment share one identity", () => {
    const pr = parseGitHubUrl("https://github.com/acme/widgets/pull/42")!
    const diff = parseGitHubUrl("https://github.com/acme/widgets/pull/42/files#diff-abc123")!
    const comment = parseGitHubUrl("https://github.com/acme/widgets/pull/42#issuecomment-99")!
    expect(githubTargetIdentity(pr)).toBe("pull:acme/widgets:42")
    expect(githubTargetIdentity(diff)).toBe("pull:acme/widgets:42")
    expect(githubTargetIdentity(comment)).toBe("pull:acme/widgets:42")
  })
})

describe("findGithubPreviewMatches", () => {
  test("matches the PR row, its diff row, and its comment row", async () => {
    const prRow = makeRow({ id: "lp_pr" })
    const diffRow = makeRow({
      id: "lp_diff",
      url: "https://github.com/acme/widgets/pull/42/files#diff-abc123",
      normalizedUrl: "https://github.com/acme/widgets/pull/42/files#diff-abc123",
      previewType: "github_diff",
    })
    const commentRow = makeRow({
      id: "lp_comment",
      url: "https://github.com/acme/widgets/pull/42#issuecomment-99",
      normalizedUrl: "https://github.com/acme/widgets/pull/42#issuecomment-99",
      previewType: "github_comment",
    })
    const spy = spyOn(LinkPreviewRepository, "findByNormalizedUrlPrefix").mockResolvedValue([
      prRow,
      diffRow,
      commentRow,
    ])

    const matches = await findGithubPreviewMatches(fakePool, WORKSPACE_ID, ["https://github.com/acme/widgets/pull/42"])

    expect(matches.map((m) => m.id).sort()).toEqual(["lp_comment", "lp_diff", "lp_pr"])
    // Prefix escaping applied at the DB boundary.
    expect(spy).toHaveBeenCalledWith(fakePool, WORKSPACE_ID, "https://github.com/acme/widgets/pull/42")
  })

  test("excludes a different PR number that shares the coarse prefix", async () => {
    const otherPr = makeRow({
      id: "lp_other",
      url: "https://github.com/acme/widgets/pull/420",
      normalizedUrl: "https://github.com/acme/widgets/pull/420",
    })
    spyOn(LinkPreviewRepository, "findByNormalizedUrlPrefix").mockResolvedValue([otherPr])

    const matches = await findGithubPreviewMatches(fakePool, WORKSPACE_ID, ["https://github.com/acme/widgets/pull/42"])

    expect(matches).toEqual([])
  })
})

describe("refreshLinkPreview", () => {
  function fakeService(
    preview: LinkPreview | null,
    applyResult: { applied: true } | { applied: false; fetchedAt: Date | null; refreshVersion: number } = {
      applied: true,
    }
  ) {
    return {
      getPreviewById: mock(async () => preview),
      applyRefreshedMetadata: mock(async () => applyResult),
      recordRefreshCheck: mock(async () => true),
    } as unknown as LinkPreviewService & {
      getPreviewById: ReturnType<typeof mock>
      applyRefreshedMetadata: ReturnType<typeof mock>
      recordRefreshCheck: ReturnType<typeof mock>
    }
  }

  const wis = {} as unknown as WorkspaceIntegrationService

  test("debounces a row fetched within the window, reporting remaining window + version", async () => {
    const fetchedAt = new Date(Date.now() - 2_000)
    const service = fakeService(makeRow({ fetchedAt, refreshVersion: 4 }))
    const fetchSpy = spyOn(githubPreview, "fetchGitHubPreview")

    const result = await refreshLinkPreview(
      { linkPreviewService: service, workspaceIntegrationService: wis },
      { workspaceId: WORKSPACE_ID, previewId: "lp_pr", debounceMs: 10_000 }
    )

    expect(result.refreshed).toBe(false)
    if (result.refreshed) throw new Error("expected debounced")
    expect(result.reason).toBe("debounced")
    if (result.reason !== "debounced") throw new Error("expected debounced")
    expect(result.refreshVersion).toBe(4)
    // ~8s remaining (10s window minus the 2s already elapsed); allow scheduling jitter.
    expect(result.retryAfterMs).toBeGreaterThan(7_000)
    expect(result.retryAfterMs).toBeLessThanOrEqual(8_000)
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(service.applyRefreshedMetadata).not.toHaveBeenCalled()
  })

  test("does not downgrade when the GitHub fetch returns nothing", async () => {
    const service = fakeService(makeRow({ refreshVersion: 3 }))
    spyOn(githubPreview, "fetchGitHubPreview").mockResolvedValue(null)

    const result = await refreshLinkPreview(
      { linkPreviewService: service, workspaceIntegrationService: wis },
      { workspaceId: WORKSPACE_ID, previewId: "lp_pr" }
    )

    expect(result).toEqual({ refreshed: false, reason: "fetch_empty", refreshVersion: 3 })
    expect(service.applyRefreshedMetadata).not.toHaveBeenCalled()
  })

  test("the winner writes and captures the pre-fetch version (compare-and-set)", async () => {
    const service = fakeService(makeRow({ fetchedAt: new Date(Date.now() - 60_000), refreshVersion: 5 }), {
      applied: true,
    })
    spyOn(githubPreview, "fetchGitHubPreview").mockResolvedValue(REFRESHED_METADATA)

    const result = await refreshLinkPreview(
      { linkPreviewService: service, workspaceIntegrationService: wis },
      { workspaceId: WORKSPACE_ID, previewId: "lp_pr" }
    )

    expect(result).toEqual({ refreshed: true })
    expect(service.applyRefreshedMetadata).toHaveBeenCalledWith(WORKSPACE_ID, "lp_pr", REFRESHED_METADATA, {
      expectedRefreshVersion: 5,
    })
  })

  test("a compare-and-set loss reports conflict with the winner's version", async () => {
    const winnerFetchedAt = new Date()
    const service = fakeService(makeRow({ fetchedAt: new Date(Date.now() - 60_000), refreshVersion: 5 }), {
      applied: false,
      fetchedAt: winnerFetchedAt,
      refreshVersion: 6,
    })
    spyOn(githubPreview, "fetchGitHubPreview").mockResolvedValue(REFRESHED_METADATA)

    const result = await refreshLinkPreview(
      { linkPreviewService: service, workspaceIntegrationService: wis },
      { workspaceId: WORKSPACE_ID, previewId: "lp_pr" }
    )

    expect(result).toEqual({ refreshed: false, reason: "conflict", refreshVersion: 6, fetchedAt: winnerFetchedAt })
  })
})

describe("refreshLinkPreview conditional (viewport nudge)", () => {
  function fakeService(preview: LinkPreview | null) {
    return {
      getPreviewById: mock(async () => preview),
      applyRefreshedMetadata: mock(async () => ({ applied: true })),
      recordRefreshCheck: mock(async () => true),
    } as unknown as LinkPreviewService & {
      getPreviewById: ReturnType<typeof mock>
      applyRefreshedMetadata: ReturnType<typeof mock>
      recordRefreshCheck: ReturnType<typeof mock>
    }
  }

  const wis = {} as unknown as WorkspaceIntegrationService
  const stale = () => new Date(Date.now() - 60_000)

  test("a 304 gate answer touches fetched_at and skips the full fetch", async () => {
    const service = fakeService(makeRow({ fetchedAt: stale(), refreshVersion: 7, refreshEtag: '"v7"' }))
    const gateSpy = spyOn(githubPreview, "checkGitHubRefreshGate").mockResolvedValue({ outcome: "not_modified" })
    const fetchSpy = spyOn(githubPreview, "fetchGitHubPreview")

    const result = await refreshLinkPreview(
      { linkPreviewService: service, workspaceIntegrationService: wis },
      { workspaceId: WORKSPACE_ID, previewId: "lp_pr", conditional: true }
    )

    expect(result).toEqual({ refreshed: false, reason: "not_modified" })
    expect(gateSpy).toHaveBeenCalledWith(WORKSPACE_ID, "https://github.com/acme/widgets/pull/42", '"v7"', wis)
    expect(service.recordRefreshCheck).toHaveBeenCalledWith(WORKSPACE_ID, "lp_pr", 7)
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(service.applyRefreshedMetadata).not.toHaveBeenCalled()
  })

  test("an unavailable gate skips everything without downgrading", async () => {
    const service = fakeService(makeRow({ fetchedAt: stale(), refreshVersion: 3 }))
    spyOn(githubPreview, "checkGitHubRefreshGate").mockResolvedValue({ outcome: "unavailable" })
    const fetchSpy = spyOn(githubPreview, "fetchGitHubPreview")

    const result = await refreshLinkPreview(
      { linkPreviewService: service, workspaceIntegrationService: wis },
      { workspaceId: WORKSPACE_ID, previewId: "lp_pr", conditional: true }
    )

    expect(result).toEqual({ refreshed: false, reason: "fetch_empty", refreshVersion: 3 })
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(service.applyRefreshedMetadata).not.toHaveBeenCalled()
    expect(service.recordRefreshCheck).not.toHaveBeenCalled()
  })
})
