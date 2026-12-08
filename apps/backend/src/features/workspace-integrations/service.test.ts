import { describe, it, expect, spyOn } from "bun:test"
import type { Pool } from "pg"
import { GitHubClient, WorkspaceIntegrationService } from "./service"
import type { GitHubAppConfig, LinearOAuthConfig } from "../../lib/env"

const githubDisabled: GitHubAppConfig = {
  enabled: false,
  appId: "",
  appSlug: "",
  privateKey: "",
  integrationSecret: "secret",
}

const linearDisabled: LinearOAuthConfig = {
  enabled: false,
  clientId: "",
  clientSecret: "",
  redirectUri: "",
  integrationSecret: "secret",
}

const githubEnabled: GitHubAppConfig = {
  enabled: true,
  appId: "123456",
  appSlug: "threa-test",
  privateKey: "-----BEGIN RSA PRIVATE KEY-----\nMIItest\n-----END RSA PRIVATE KEY-----",
  integrationSecret: "secret",
}

// A pool that throws if touched — the no-app paths must resolve before any query.
const explodingPool = {
  query: () => {
    throw new Error("pool should not be queried when no GitHub app is configured")
  },
} as unknown as Pool

function makeService(): WorkspaceIntegrationService {
  return new WorkspaceIntegrationService({ pool: explodingPool, github: githubDisabled, linear: linearDisabled })
}

// Build a service whose app is configured and whose integration lookup returns a
// single canned row, so the rate-limit branch is reachable without a real DB.
function makeServiceWithRow(row: Record<string, unknown>): WorkspaceIntegrationService {
  const pool = { query: async () => ({ rows: [row] }) } as unknown as Pool
  return new WorkspaceIntegrationService({ pool, github: githubEnabled, linear: linearDisabled })
}

describe("getGithubClient unauthenticated fallback", () => {
  it("returns an anonymous GitHub client when the fallback is requested, so public repos still work", async () => {
    const service = makeService()
    const client = await service.getGithubClient("ws_1", { allowUnauthenticatedFallback: true })
    expect(client).toBeInstanceOf(GitHubClient)
  })

  it("does NOT fall back to anonymous when an active integration is near its rate limit", async () => {
    // A throttled installation is a back-off circuit-breaker, not a missing
    // integration: it must keep returning null (surfaced as GITHUB_NOT_CONNECTED)
    // rather than silently downgrade a heavy user onto the per-IP anonymous quota.
    const resetInFuture = new Date(Date.now() + 60 * 60 * 1000).toISOString()
    const service = makeServiceWithRow({
      id: "wsi_1",
      workspace_id: "ws_1",
      provider: "github",
      status: "active",
      credentials: {},
      metadata: { rateLimitRemaining: 5, rateLimitResetAt: resetInFuture },
      installed_by: "user_1",
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    })
    const client = await service.getGithubClient("ws_1", { allowUnauthenticatedFallback: true })
    expect(client).toBeNull()
  })
})

describe("GitHubClient captureRateLimit is best-effort", () => {
  const credentials = {
    installationId: 42,
    accessToken: "at",
    tokenExpiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
  }
  const metadata = {
    organizationName: "acme",
    accountType: "Organization" as const,
    repositorySelection: "all" as const,
    configurationUrl: null,
    permissions: {},
    repositories: [],
    rateLimitRemaining: null,
    rateLimitResetAt: null,
  }
  const record = {
    id: "wsi_1",
    workspaceId: "ws_1",
    provider: "github" as const,
    status: "active" as const,
    credentials: {},
    metadata: {},
    installedBy: "user_1",
    installationId: "42",
    version: 1,
    createdAt: new Date(),
    updatedAt: new Date(),
  }

  it("a rate-limit DB failure during a 401 does not replace the GitHub error nor skip the refresh", async () => {
    const service = new WorkspaceIntegrationService({
      pool: explodingPool,
      github: githubEnabled,
      linear: linearDisabled,
    })

    // The rate-limit persist blows up (DB down). Without the best-effort wrapper
    // this would propagate from the catch path and pre-empt the 401 branch.
    const updateSpy = spyOn(service, "updateGithubRateLimitMetadata").mockRejectedValue(new Error("DB down"))
    // Refresh fails, so the flow rethrows the ORIGINAL GitHub 401 (proving the
    // 401 branch was reached — the retry path executed — and the DB error was
    // swallowed rather than surfaced).
    const refreshSpy = spyOn(service, "refreshGithubCredentialsForClient").mockResolvedValue(null)

    const client = new GitHubClient(service, "ws_1", record, credentials, metadata)
    const githubError = Object.assign(new Error("Unauthorized"), {
      status: 401,
      response: { headers: { "x-ratelimit-remaining": "50", "x-ratelimit-reset": "1234567890" } },
    })
    ;(client as unknown as { octokit: { request: () => Promise<unknown> } }).octokit = {
      request: async () => {
        throw githubError
      },
    }

    await expect(client.request("GET /x")).rejects.toBe(githubError)
    expect(updateSpy).toHaveBeenCalled()
    expect(refreshSpy).toHaveBeenCalled()
  })

  it("advances the cached version after a winning capture so a reused client's next capture CASes on the fresh generation", async () => {
    // Regression: a memoized agent-turn client / multi-call preview reuses one
    // GitHubClient across many requests. If a winning capture did not advance the
    // cached version, request 2 would CAS on the stale frozen version, match 0
    // rows, and drop every reading after the first — starving isNearGithubRateLimit.
    const service = new WorkspaceIntegrationService({
      pool: explodingPool,
      github: githubEnabled,
      linear: linearDisabled,
    })
    const captureSpy = spyOn(service, "updateGithubRateLimitMetadata")
      .mockResolvedValueOnce({ metadata: { ...metadata, rateLimitRemaining: 90 }, version: 2 })
      .mockResolvedValueOnce({ metadata: { ...metadata, rateLimitRemaining: 40 }, version: 3 })

    const client = new GitHubClient(service, "ws_1", { ...record, version: 1 }, credentials, metadata)
    let remaining = 90
    ;(client as unknown as { octokit: { request: () => Promise<unknown> } }).octokit = {
      request: async () => ({
        data: {},
        headers: { "x-ratelimit-remaining": String(remaining), "x-ratelimit-reset": "1234567890" },
      }),
    }

    await client.request("GET /a")
    remaining = 40
    await client.request("GET /b")

    // expectedVersion is the 6th positional arg. First capture CASes on the
    // initial version; second CASes on the version the first win returned.
    expect(captureSpy.mock.calls[0][5]).toBe(1)
    expect(captureSpy.mock.calls[1][5]).toBe(2)
  })
})

describe("GitHubClient requestConditional", () => {
  function makeClient(requestImpl: (route: string, parameters?: Record<string, unknown>) => Promise<unknown>) {
    const service = new WorkspaceIntegrationService({
      pool: explodingPool,
      github: githubEnabled,
      linear: linearDisabled,
    })
    // Anonymous client: no record/credentials, so captureRateLimit no-ops and
    // the exploding pool proves nothing touches the DB.
    const client = GitHubClient.anonymous(service, "ws_1")
    ;(client as unknown as { octokit: { request: typeof requestImpl } }).octokit = { request: requestImpl }
    return client
  }

  it("passes If-None-Match and maps octokit's 304 throw to { status: 304 }", async () => {
    let seenHeaders: Record<string, unknown> | undefined
    const client = makeClient(async (_route, parameters) => {
      seenHeaders = parameters?.headers as Record<string, unknown>
      throw Object.assign(new Error("Not modified"), { status: 304, response: { headers: {} } })
    })

    const result = await client.requestConditional("GET /repos/{owner}/{repo}/pulls/{pull_number}", {}, '"v1"')

    expect(result).toEqual({ status: 304 })
    expect(seenHeaders?.["if-none-match"]).toBe('"v1"')
  })
})

describe("getAvailableToolCategories", () => {
  it("returns web + workspace only when no integrations are enabled, without touching the DB", async () => {
    const service = makeService()
    expect(await service.getAvailableToolCategories("ws_1")).toEqual(["web", "workspace"])
  })

  it("includes github when its integration is enabled and connected (active)", async () => {
    const service = makeServiceWithRow({
      id: "wsi_1",
      workspace_id: "ws_1",
      provider: "github",
      status: "active",
      credentials: {},
      metadata: {},
      installed_by: "user_1",
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    })
    expect(await service.getAvailableToolCategories("ws_1")).toEqual(["web", "workspace", "github"])
  })

  it("omits github when enabled for the deployment but not connected for the workspace", async () => {
    const pool = { query: async () => ({ rows: [] }) } as unknown as Pool
    const service = new WorkspaceIntegrationService({ pool, github: githubEnabled, linear: linearDisabled })
    expect(await service.getAvailableToolCategories("ws_1")).toEqual(["web", "workspace"])
  })
})
