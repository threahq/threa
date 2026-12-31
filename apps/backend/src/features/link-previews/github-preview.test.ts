import { describe, expect, test } from "bun:test"
import { fetchGitHubPreview } from "./github-preview"
import type { WorkspaceIntegrationService } from "../workspace-integrations"

describe("fetchGitHubPreview", () => {
  test("builds a rich pull request preview", async () => {
    const preview = await fetchGitHubPreview("ws_123", "https://github.com/octocat/hello-world/pull/42", {
      async getGithubClient() {
        return {
          async request(route: string) {
            switch (route) {
              case "GET /repos/{owner}/{repo}":
                return {
                  owner: { login: "octocat" },
                  name: "hello-world",
                  full_name: "octocat/hello-world",
                  private: true,
                }
              case "GET /repos/{owner}/{repo}/pulls/{pull_number}":
                return {
                  number: 42,
                  title: "Ship the thing",
                  state: "open",
                  merged_at: null,
                  user: { login: "kris", avatar_url: "https://avatars.example/kris.png" },
                  base: { ref: "main" },
                  head: { ref: "feature/github-preview" },
                  additions: 12,
                  deletions: 4,
                  requested_reviewers: [{ login: "reviewer-a" }],
                  requested_teams: [],
                  created_at: "2026-04-07T10:00:00.000Z",
                  updated_at: "2026-04-07T11:00:00.000Z",
                }
              case "GET /repos/{owner}/{repo}/pulls/{pull_number}/reviews":
                return [
                  { user: { login: "alice" }, state: "COMMENTED" },
                  { user: { login: "alice" }, state: "APPROVED" },
                  { user: { login: "bob" }, state: "CHANGES_REQUESTED" },
                ]
              default:
                throw new Error(`Unexpected route: ${route}`)
            }
          },
        }
      },
    } as unknown as WorkspaceIntegrationService)

    expect(preview).not.toBeNull()
    expect(preview).toMatchObject({
      previewType: "github_pr",
      previewData: {
        repository: {
          owner: "octocat",
          name: "hello-world",
          fullName: "octocat/hello-world",
          private: true,
        },
        data: {
          title: "Ship the thing",
          number: 42,
          state: "open",
          baseBranch: "main",
          headBranch: "feature/github-preview",
          additions: 12,
          deletions: 4,
          reviewStatusSummary: {
            approvals: 1,
            changesRequested: 1,
            comments: 0,
            pendingReviewers: 1,
          },
        },
      },
      status: "completed",
      siteName: "GitHub",
    })
  })

  test("should show an issue's label colors in one form, and gray when the color is missing or malformed", async () => {
    const preview = await fetchGitHubPreview("ws_123", "https://github.com/octocat/hello-world/issues/7", {
      async getGithubClient() {
        return {
          async request(route: string) {
            switch (route) {
              case "GET /repos/{owner}/{repo}":
                return { owner: { login: "octocat" }, name: "hello-world", full_name: "octocat/hello-world" }
              case "GET /repos/{owner}/{repo}/issues/{issue_number}":
                return {
                  number: 7,
                  title: "Broken thing",
                  state: "open",
                  user: { login: "octocat" },
                  labels: [
                    { name: "bug", color: "D73A4A" },
                    { name: "docs", color: "#0075ca" },
                    { name: "odd", color: "red" },
                    { name: "bare" },
                  ],
                  created_at: "2026-04-07T10:00:00.000Z",
                  updated_at: "2026-04-07T11:00:00.000Z",
                }
              default:
                throw new Error(`Unexpected route: ${route}`)
            }
          },
        }
      },
    } as unknown as WorkspaceIntegrationService)

    expect(preview).toMatchObject({
      previewData: {
        data: {
          labels: [
            { name: "bug", color: "d73a4a" },
            { name: "docs", color: "0075ca" },
            { name: "odd", color: "999999" },
            { name: "bare", color: "999999" },
          ],
        },
      },
    })
  })

  test("builds a diff preview for pull request changes anchors", async () => {
    const preview = await fetchGitHubPreview(
      "ws_123",
      "https://github.com/octocat/hello-world/pull/42/changes#diff-b335630551682c19a781afebcf4d07bf978fb1f8ac04c6bf87428ed5106870f5R8-R10",
      {
        async getGithubClient() {
          return {
            async request(route: string) {
              switch (route) {
                case "GET /repos/{owner}/{repo}":
                  return {
                    owner: { login: "octocat" },
                    name: "hello-world",
                    full_name: "octocat/hello-world",
                    private: true,
                  }
                case "GET /repos/{owner}/{repo}/pulls/{pull_number}":
                  return {
                    number: 42,
                    title: "Ship the thing",
                    state: "open",
                    merged_at: null,
                    user: { login: "kris", avatar_url: "https://avatars.example/kris.png" },
                    base: { ref: "main" },
                    head: { ref: "feature/github-preview" },
                    additions: 12,
                    deletions: 4,
                    created_at: "2026-04-07T10:00:00.000Z",
                    updated_at: "2026-04-07T11:00:00.000Z",
                  }
                case "GET /repos/{owner}/{repo}/pulls/{pull_number}/files":
                  return [
                    {
                      filename: "README.md",
                      status: "modified",
                      additions: 3,
                      deletions: 0,
                      patch: "@@ -7,1 +7,4 @@\n existing line\n+new line 1\n+new line 2\n+new line 3",
                    },
                  ]
                default:
                  throw new Error(`Unexpected route: ${route}`)
              }
            },
          }
        },
      } as unknown as WorkspaceIntegrationService
    )

    expect(preview).toMatchObject({
      previewType: "github_diff",
      title: "README.md",
      previewData: {
        type: "github_diff",
        data: {
          path: "README.md",
          changeType: "modified",
          anchorSide: "right",
          anchorStartLine: 8,
          anchorEndLine: 10,
          additions: 3,
          deletions: 0,
          lines: [
            { type: "context", oldNumber: 7, newNumber: 7, text: "existing line", selected: false },
            { type: "add", oldNumber: null, newNumber: 8, text: "new line 1", selected: true },
            { type: "add", oldNumber: null, newNumber: 9, text: "new line 2", selected: true },
            { type: "add", oldNumber: null, newNumber: 10, text: "new line 3", selected: true },
          ],
        },
      },
    })
  })

  test("resolves GitHub blob refs that contain slashes", async () => {
    const requests: Array<{ route: string; params: Record<string, unknown> | undefined }> = []

    const preview = await fetchGitHubPreview(
      "ws_123",
      "https://github.com/octocat/hello-world/blob/feature/foo/src/app.ts#L2-L3",
      {
        async getGithubClient() {
          return {
            async request(route: string, params?: Record<string, unknown>) {
              requests.push({ route, params })

              if (route === "GET /repos/{owner}/{repo}") {
                return {
                  owner: { login: "octocat" },
                  name: "hello-world",
                  full_name: "octocat/hello-world",
                  private: false,
                }
              }

              if (route === "GET /repos/{owner}/{repo}/contents/{path}") {
                if (params?.ref === "feature" && params?.path === "foo/src/app.ts") {
                  throw new Error("not found")
                }

                if (params?.ref === "feature/foo" && params?.path === "src/app.ts") {
                  return {
                    type: "file",
                    content: Buffer.from("line1\nline2\nline3\nline4").toString("base64"),
                  }
                }
              }

              throw new Error(`Unexpected route: ${route}`)
            },
          }
        },
      } as unknown as WorkspaceIntegrationService
    )

    expect(preview).not.toBeNull()
    expect(preview).toMatchObject({
      previewType: "github_file",
      previewData: {
        data: {
          renderMode: "snippet",
          ref: "feature/foo",
          path: "src/app.ts",
          startLine: 2,
          endLine: 3,
          lines: [
            { number: 2, text: "line2" },
            { number: 3, text: "line3" },
          ],
        },
      },
    })

    expect(requests).toEqual([
      { route: "GET /repos/{owner}/{repo}", params: { owner: "octocat", repo: "hello-world" } },
      {
        route: "GET /repos/{owner}/{repo}/contents/{path}",
        params: { owner: "octocat", repo: "hello-world", path: "foo/src/app.ts", ref: "feature" },
      },
      {
        route: "GET /repos/{owner}/{repo}/contents/{path}",
        params: { owner: "octocat", repo: "hello-world", path: "src/app.ts", ref: "feature/foo" },
      },
    ])
  })

  test("caps blob path resolution at the configured ref-depth instead of grinding through every segment", async () => {
    const requests: Array<{ route: string; params: Record<string, unknown> | undefined }> = []

    const preview = await fetchGitHubPreview(
      "ws_123",
      "https://github.com/octocat/hello-world/blob/a/b/c/d/e/f/g/h/i.ts",
      {
        async getGithubClient() {
          return {
            async request(route: string, params?: Record<string, unknown>) {
              requests.push({ route, params })

              if (route === "GET /repos/{owner}/{repo}") {
                return {
                  owner: { login: "octocat" },
                  name: "hello-world",
                  full_name: "octocat/hello-world",
                  private: false,
                }
              }

              if (route === "GET /repos/{owner}/{repo}/contents/{path}") {
                throw new Error("not found")
              }

              throw new Error(`Unexpected route: ${route}`)
            },
          }
        },
      } as unknown as WorkspaceIntegrationService
    )

    expect(preview).toBeNull()
    const contentsCalls = requests.filter((r) => r.route === "GET /repos/{owner}/{repo}/contents/{path}")
    expect(contentsCalls).toHaveLength(5)
    expect(contentsCalls.map((r) => r.params?.ref)).toEqual(["a", "a/b", "a/b/c", "a/b/c/d", "a/b/c/d/e"])
  })

  test("builds a README-backed file preview for tree URLs", async () => {
    const preview = await fetchGitHubPreview("ws_123", "https://github.com/octocat/hello-world/tree/main", {
      async getGithubClient() {
        return {
          async request(route: string, params?: Record<string, unknown>) {
            if (route === "GET /repos/{owner}/{repo}") {
              return {
                owner: { login: "octocat" },
                name: "hello-world",
                full_name: "octocat/hello-world",
                private: true,
              }
            }

            if (route === "GET /repos/{owner}/{repo}/contents/{path}") {
              if (params?.path === "README.md" && params?.ref === "main") {
                return {
                  type: "file",
                  content: Buffer.from("# Hello\nworld\n").toString("base64"),
                }
              }
            }

            throw new Error(`Unexpected route: ${route}`)
          },
        }
      },
    } as unknown as WorkspaceIntegrationService)

    expect(preview).toMatchObject({
      previewType: "github_file",
      title: "README.md",
      description: "main · Markdown",
      previewData: {
        type: "github_file",
        data: {
          renderMode: "markdown",
          markdownContent: "# Hello\nworld",
          ref: "main",
          path: "README.md",
          lines: [
            { number: 1, text: "# Hello" },
            { number: 2, text: "world" },
          ],
        },
      },
    })
  })

  test("renders blob URLs to .md files as markdown", async () => {
    const preview = await fetchGitHubPreview(
      "ws_123",
      "https://github.com/octocat/hello-world/blob/main/docs/notes.md",
      {
        async getGithubClient() {
          return {
            async request(route: string, params?: Record<string, unknown>) {
              if (route === "GET /repos/{owner}/{repo}") {
                return {
                  owner: { login: "octocat" },
                  name: "hello-world",
                  full_name: "octocat/hello-world",
                  private: false,
                }
              }

              if (route === "GET /repos/{owner}/{repo}/contents/{path}") {
                if (params?.ref === "main" && params?.path === "docs/notes.md") {
                  return {
                    type: "file",
                    content: Buffer.from("# Notes\n\nSome body text.").toString("base64"),
                  }
                }
              }

              throw new Error(`Unexpected route: ${route}`)
            },
          }
        },
      } as unknown as WorkspaceIntegrationService
    )

    expect(preview).toMatchObject({
      previewType: "github_file",
      title: "docs/notes.md",
      previewData: {
        data: {
          renderMode: "markdown",
          markdownContent: "# Notes\n\nSome body text.",
          ref: "main",
          path: "docs/notes.md",
        },
      },
    })
  })

  test("keeps snippet view for blob URLs to .md files when a line range is requested", async () => {
    const preview = await fetchGitHubPreview(
      "ws_123",
      "https://github.com/octocat/hello-world/blob/main/docs/notes.md#L2-L3",
      {
        async getGithubClient() {
          return {
            async request(route: string, params?: Record<string, unknown>) {
              if (route === "GET /repos/{owner}/{repo}") {
                return {
                  owner: { login: "octocat" },
                  name: "hello-world",
                  full_name: "octocat/hello-world",
                  private: false,
                }
              }

              if (
                route === "GET /repos/{owner}/{repo}/contents/{path}" &&
                params?.ref === "main" &&
                params?.path === "docs/notes.md"
              ) {
                return {
                  type: "file",
                  content: Buffer.from("# Notes\n\nSome body text.\nMore.").toString("base64"),
                }
              }

              throw new Error(`Unexpected route: ${route}`)
            },
          }
        },
      } as unknown as WorkspaceIntegrationService
    )

    expect(preview).toMatchObject({
      previewType: "github_file",
      previewData: {
        data: {
          renderMode: "snippet",
          markdownContent: null,
          startLine: 2,
          endLine: 3,
          lines: [
            { number: 2, text: "" },
            { number: 3, text: "Some body text." },
          ],
        },
      },
    })
  })
})
