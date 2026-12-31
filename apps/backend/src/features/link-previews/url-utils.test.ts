import { describe, test, expect } from "bun:test"
import { parseMarkdown } from "@threahq/prosemirror"
import {
  normalizeUrl,
  extractUrls,
  detectContentType,
  isBlockedUrl,
  parseInAppLink,
  parseGitHubUrl,
  parseLinearUrl,
} from "./url-utils"

describe("normalizeUrl", () => {
  test("strips tracking parameters", () => {
    expect(normalizeUrl("https://example.com/page?utm_source=twitter&utm_medium=social&key=val")).toBe(
      "https://example.com/page?key=val"
    )
  })

  test("should give one address when two links differ only in the order of their query parameters", () => {
    expect(normalizeUrl("https://example.com/page?b=2&a=1")).toBe(normalizeUrl("https://example.com/page?a=1&b=2"))
  })

  test("normalizes GitHub file column anchors down to line ranges", () => {
    expect(normalizeUrl("https://github.com/octocat/hello-world/blob/main/src/app.ts#L14C2-L17C9")).toBe(
      "https://github.com/octocat/hello-world/blob/main/src/app.ts#L14-L17"
    )
    expect(normalizeUrl("https://github.com/octocat/hello-world/blob/main/src/app.ts#L14C2")).toBe(
      "https://github.com/octocat/hello-world/blob/main/src/app.ts#L14"
    )
  })
})

describe("extractUrls", () => {
  test("uses authoritative document links and plaintext URL extraction when contentJson is available", () => {
    const contentJson = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            {
              type: "text",
              text: "F2 — https://github.com/threahq/threa/pull/1316.",
              marks: [{ type: "bold" }],
            },
            { type: "text", text: " Reference " },
            {
              type: "text",
              text: "the channel",
              marks: [
                {
                  type: "link",
                  attrs: {
                    href: "https://app.threa.io/w/ws_1/s/stream_1?m=msg_1",
                  },
                },
              ],
            },
          ],
        },
      ],
    }

    expect(extractUrls(contentJson, ["https://app.threa.io"])).toEqual([
      "https://github.com/threahq/threa/pull/1316",
      "https://app.threa.io/w/ws_1/s/stream_1?m=msg_1",
    ])
  })

  test("handles bare URLs with balanced parentheses (Wikipedia-style)", () => {
    const md = "See https://en.wikipedia.org/wiki/Foo_(bar) for details"
    expect(extractUrls(parseMarkdown(md))).toEqual(["https://en.wikipedia.org/wiki/Foo_(bar)"])
  })

  test("strips unbalanced trailing paren from bare URL in prose", () => {
    const md = "(see https://example.com/page)"
    expect(extractUrls(parseMarkdown(md))).toEqual(["https://example.com/page"])
  })

  test("deduplicates by normalized URL", () => {
    const md = "Check [link](https://example.com/page?utm_source=twitter) and https://example.com/page"
    expect(extractUrls(parseMarkdown(md))).toEqual(["https://example.com/page?utm_source=twitter"])
  })

  test("skips attachment: links", () => {
    const md = "[file](attachment:abc123)"
    expect(extractUrls(parseMarkdown(md))).toEqual([])
  })
})

describe("detectContentType", () => {
  test("returns website for HTML and unknown extensions", () => {
    expect(detectContentType("https://example.com/page.html")).toBe("website")
    expect(detectContentType("https://example.com/page")).toBe("website")
    expect(detectContentType("https://example.com/")).toBe("website")
  })
})

describe("isBlockedUrl", () => {
  test("blocks localhost", () => {
    expect(isBlockedUrl("http://localhost/admin")).toBe(true)
    expect(isBlockedUrl("http://localhost:8080/api")).toBe(true)
  })

  test("blocks private class A (10.x)", () => {
    expect(isBlockedUrl("http://10.0.0.1/internal")).toBe(true)
    expect(isBlockedUrl("http://10.255.255.255/")).toBe(true)
  })

  test.each([
    "http://172.16.0.1/",
    "http://172.31.255.255/",
    "http://192.168.1.1/",
    "http://[::]:8080/",
    "http://[0:0:0:0:0:0:0:0]/",
    "not-a-url",
  ])("blocks %s (private class B/C, unspecified IPv6, unparseable)", (url) => {
    expect(isBlockedUrl(url)).toBe(true)
  })

  test("does not block non-private 172.x", () => {
    expect(isBlockedUrl("http://172.15.0.1/")).toBe(false)
    expect(isBlockedUrl("http://172.32.0.1/")).toBe(false)
  })

  test("blocks IPv4-mapped IPv6 addresses", () => {
    expect(isBlockedUrl("http://[::ffff:127.0.0.1]/")).toBe(true)
    expect(isBlockedUrl("http://[::ffff:a9fe:a9fe]/latest/meta-data/")).toBe(true)
  })

  test("blocks cloud metadata hostnames", () => {
    expect(isBlockedUrl("http://metadata.google.internal/")).toBe(true)
  })

  test("allows public URLs", () => {
    expect(isBlockedUrl("https://example.com/page")).toBe(false)
    expect(isBlockedUrl("https://github.com/user/repo")).toBe(false)
    expect(isBlockedUrl("https://en.wikipedia.org/wiki/Article")).toBe(false)
  })
})

describe("extractUrls SSRF filtering", () => {
  test("filters out private/internal URLs", () => {
    const md = "Check http://127.0.0.1:3000/admin and https://example.com/page"
    expect(extractUrls(parseMarkdown(md))).toEqual(["https://example.com/page"])
  })

  test("allows known app origins to bypass SSRF check", () => {
    const md = "See http://localhost:5173/w/ws_123/s/stream_456?m=msg_789"
    expect(extractUrls(parseMarkdown(md))).toEqual([])
    expect(extractUrls(parseMarkdown(md), ["http://localhost:5173"])).toEqual([
      "http://localhost:5173/w/ws_123/s/stream_456?m=msg_789",
    ])
  })
})

describe("parseInAppLink", () => {
  const origins = ["https://app.threa.io", "http://localhost:5173"]

  test("parses a message link (stream path with ?m=)", () => {
    expect(parseInAppLink("https://app.threa.io/w/ws_123/s/stream_456?m=msg_789", origins)).toEqual({
      kind: "message",
      workspaceId: "ws_123",
      streamId: "stream_456",
      messageId: "msg_789",
    })
  })

  test("parses a delegation link", () => {
    expect(parseInAppLink("https://app.threa.io/w/ws_123/delegations/dlg_1", origins)).toEqual({
      kind: "delegation",
      workspaceId: "ws_123",
      delegationId: "dlg_1",
    })
  })

  test("returns null for unrecognized origin", () => {
    expect(parseInAppLink("https://evil.com/w/ws_123/s/stream_456", origins)).toBeNull()
    expect(parseInAppLink("https://evil.com/w/ws_123/memos/memo_1", origins)).toBeNull()
    expect(parseInAppLink("https://evil.com/w/ws_123/board?panel=conv:conv_1", origins)).toBeNull()
  })
})

describe("parseGitHubUrl", () => {
  test("parses pull request URLs", () => {
    expect(parseGitHubUrl("https://github.com/octocat/hello-world/pull/12")).toEqual({
      type: "github_pr",
      owner: "octocat",
      repo: "hello-world",
      number: 12,
    })
  })

  test("parses pull request diff URLs with highlighted right-side ranges", () => {
    expect(
      parseGitHubUrl(
        "https://github.com/octocat/hello-world/pull/12/changes#diff-b335630551682c19a781afebcf4d07bf978fb1f8ac04c6bf87428ed5106870f5R8-R10"
      )
    ).toEqual({
      type: "github_diff",
      owner: "octocat",
      repo: "hello-world",
      number: 12,
      diffPathHash: "b335630551682c19a781afebcf4d07bf978fb1f8ac04c6bf87428ed5106870f5",
      anchorSide: "right",
      anchorStartLine: 8,
      anchorEndLine: 10,
    })
  })

  test("parses blob URLs with line ranges", () => {
    expect(parseGitHubUrl("https://github.com/octocat/hello-world/blob/main/src/app.ts#L10-L12")).toEqual({
      type: "github_file",
      owner: "octocat",
      repo: "hello-world",
      source: "blob",
      blobPath: "main/src/app.ts",
      lineStart: 10,
      lineEnd: 12,
    })
  })
})

describe("parseLinearUrl", () => {
  test("parses issue URLs with a slug suffix", () => {
    expect(parseLinearUrl("https://linear.app/threa/issue/ENG-123/some-title")).toEqual({
      type: "linear_issue",
      workspaceSlug: "threa",
      identifier: "ENG-123",
    })
  })

  test("parses comment fragments into a comment match carrying the parent identifier", () => {
    expect(
      parseLinearUrl("https://linear.app/threa/issue/ENG-123/title#comment-a1b2c3d4-e5f6-7890-abcd-ef1234567890")
    ).toEqual({
      type: "linear_comment",
      workspaceSlug: "threa",
      identifier: "ENG-123",
      commentId: "a1b2c3d4-e5f6-7890-abcd-ef1234567890",
    })
  })

  test("parses project URLs with trailing slug-id", () => {
    expect(parseLinearUrl("https://linear.app/threa/project/ship-the-thing-abc123")).toEqual({
      type: "linear_project",
      workspaceSlug: "threa",
      slugId: "ship-the-thing-abc123",
    })
  })

  test("returns null for invalid identifiers", () => {
    expect(parseLinearUrl("https://linear.app/threa/issue/not-an-identifier")).toBeNull()
  })
})

describe("normalizeUrl — Linear fragments", () => {
  test("preserves comment fragment on Linear issue URLs", () => {
    const normalized = normalizeUrl(
      "https://linear.app/threa/issue/ENG-123/title#comment-a1b2c3d4-e5f6-7890-abcd-ef1234567890"
    )
    expect(normalized).toContain("#comment-a1b2c3d4-e5f6-7890-abcd-ef1234567890")
  })
})
