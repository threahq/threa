import { describe, it, expect } from "bun:test"
import { createGithubCommitsTool } from "./commits"
import { createGithubContentTool } from "./content"
import { createGithubIssuesTool } from "./issues"
import type { GitHubToolDeps } from "./deps"
import type { GitHubClient } from "../../../workspace-integrations"

type RequestFn = (route: string, params?: Record<string, unknown>) => Promise<unknown>

function makeDeps(request: RequestFn | null): GitHubToolDeps {
  return {
    workspaceId: "ws_test",
    getClient: async () => (request ? ({ request } as unknown as GitHubClient) : null),
  }
}

const toolOpts = { toolCallId: "test" }

describe("github_commits mode=list", () => {
  it("returns the not-connected error when GitHub is not installed", async () => {
    const tool = createGithubCommitsTool(makeDeps(null))
    const { output } = await tool.config.execute(
      { mode: "list", owner: "o", repo: "r", page: 1, perPage: 20 },
      toolOpts
    )
    const parsed = JSON.parse(output)
    expect(parsed.code).toBe("GITHUB_NOT_CONNECTED")
  })

  it("maps commit responses and builds github sources", async () => {
    const request: RequestFn = async (route) => {
      expect(route).toBe("GET /repos/{owner}/{repo}/commits")
      return [
        {
          sha: "abc1234def",
          commit: {
            message: "Fix authentication bug\n\nDetails follow",
            author: { date: "2026-04-20T10:00:00Z" },
          },
          author: { login: "octocat", html_url: "https://github.com/octocat" },
          html_url: "https://github.com/o/r/commit/abc1234def",
        },
      ]
    }
    const tool = createGithubCommitsTool(makeDeps(request))
    const result = await tool.config.execute({ mode: "list", owner: "o", repo: "r", page: 1, perPage: 20 }, toolOpts)
    const parsed = JSON.parse(result.output)
    expect(parsed.count).toBe(1)
    expect(parsed.commits[0].shortSha).toBe("abc1234")
    expect(parsed.commits[0].message).toBe("Fix authentication bug")
    expect(parsed.commits[0].author.login).toBe("octocat")
    expect(result.sources?.[0].type).toBe("github")
    expect(result.sources?.[0].url).toContain("abc1234")
  })
})

describe("github_commits mode=get", () => {
  it("truncates large file patches and reports sizes", async () => {
    const bigPatch = "+".repeat(50_000)
    const request: RequestFn = async (route) => {
      expect(route).toBe("GET /repos/{owner}/{repo}/commits/{ref}")
      return {
        sha: "abc1234def",
        commit: { message: "big commit", author: { date: "2026-04-20T10:00:00Z" } },
        html_url: "https://github.com/o/r/commit/abc1234def",
        files: [{ filename: "a.ts", status: "modified", additions: 100, deletions: 0, patch: bigPatch }],
        stats: { additions: 100, deletions: 0, total: 100 },
      }
    }
    const tool = createGithubCommitsTool(makeDeps(request))
    const result = await tool.config.execute(
      { mode: "get", owner: "o", repo: "r", ref: "abc1234", includeFiles: true },
      toolOpts
    )
    const parsed = JSON.parse(result.output)
    const patch = parsed.commit.files.items[0].patch
    expect(patch.truncated).toBe(true)
    expect(patch.totalBytes).toBe(50_000)
    expect(patch.text.length).toBeLessThan(50_000)
  })
})

describe("github_content mode=get_file", () => {
  it("decodes base64 content and honors line ranges", async () => {
    const lines = Array.from({ length: 10 }, (_, i) => `line ${i + 1}`).join("\n")
    const base64 = Buffer.from(lines, "utf8").toString("base64")
    const request: RequestFn = async (route) => {
      expect(route).toBe("GET /repos/{owner}/{repo}/contents/{path}")
      return {
        type: "file",
        path: "src/auth.ts",
        content: base64,
        sha: "file-sha",
        size: lines.length,
        html_url: "https://github.com/o/r/blob/main/src/auth.ts",
      }
    }
    const tool = createGithubContentTool(makeDeps(request))
    const result = await tool.config.execute(
      { mode: "get_file", owner: "o", repo: "r", path: "src/auth.ts", fromLine: 3, toLine: 5 },
      toolOpts
    )
    const parsed = JSON.parse(result.output)
    expect(parsed.file.startLine).toBe(3)
    expect(parsed.file.endLine).toBe(5)
    expect(parsed.file.content).toBe("line 3\nline 4\nline 5")
    expect(parsed.file.totalLines).toBe(10)
    expect(result.sources?.[0].type).toBe("github")
  })
})

describe("github_issues mode=get", () => {
  it("requests comments newest-first and returns them in chronological order", async () => {
    const captured: Array<Record<string, unknown> | undefined> = []
    const request: RequestFn = async (route, params) => {
      captured.push(params)
      switch (route) {
        case "GET /repos/{owner}/{repo}/issues/{issue_number}":
          return {
            number: 7,
            title: "Bug",
            state: "open",
            body: "",
            comments: 300,
            html_url: "https://github.com/o/r/issues/7",
          }
        case "GET /repos/{owner}/{repo}/issues/{issue_number}/comments":
          // GitHub returns newest-first given direction=desc; simulate.
          return [
            { id: 3, body: "newest", user: { login: "a" }, created_at: "3", updated_at: "3" },
            { id: 2, body: "middle", user: { login: "b" }, created_at: "2", updated_at: "2" },
            { id: 1, body: "oldest", user: { login: "c" }, created_at: "1", updated_at: "1" },
          ]
        default:
          throw new Error(`unexpected: ${route}`)
      }
    }
    const tool = createGithubIssuesTool(makeDeps(request))
    const { output } = await tool.config.execute(
      { mode: "get", owner: "o", repo: "r", number: 7, includeComments: true },
      toolOpts
    )
    const parsed = JSON.parse(output)
    const commentsCall = captured[1] as Record<string, unknown>
    expect(commentsCall.direction).toBe("desc")
    expect(commentsCall.sort).toBe("created")
    // Returned to caller chronologically (oldest first → newest last) so the
    // model reads the conversation naturally.
    expect(parsed.issue.comments.map((c: any) => c.id)).toEqual([1, 2, 3])
  })
})
