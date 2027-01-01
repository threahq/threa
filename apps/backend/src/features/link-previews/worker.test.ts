import { afterEach, describe, expect, mock, spyOn, test } from "bun:test"
import {
  createLinkPreviewWorker,
  decodeHtmlBytes,
  detectCharset,
  extractOEmbedDescription,
  fetchGenericMetadata,
  parseHtmlMeta,
} from "./worker"
import { GitHubPreviewTypes } from "@threahq/types"
import { addLogDestination } from "@threahq/backend-common"
import { parseMarkdown } from "@threahq/prosemirror"

function latin1Bytes(input: string): Uint8Array {
  const bytes = new Uint8Array(input.length)
  for (let i = 0; i < input.length; i++) bytes[i] = input.charCodeAt(i) & 0xff
  return bytes
}

describe("detectCharset", () => {
  test("HTTP header takes priority over meta tag", () => {
    const html = `<html><head><meta charset="iso-8859-1"></head></html>`
    expect(detectCharset("text/html; charset=utf-8", latin1Bytes(html))).toBe("utf-8")
  })
})

describe("decodeHtmlBytes", () => {
  test("parseHtmlMeta reads Swedish OG tags after ISO-8859-1 decode", async () => {
    const bytes = latin1Bytes(
      `<html><head>` +
        `<meta http-equiv="Content-Type" content="text/html; charset=iso-8859-1">` +
        `<meta property="og:title" content="Core Vitamins Man | Multivitamin för män">` +
        `<meta property="og:description" content="I Core Vitamins Man får du bland annat vitamin C, zink och extrakt från frukt och bär.">` +
        `<meta property="og:site_name" content="Svenskt Kosttillskott">` +
        `</head></html>`
    )
    const html = decodeHtmlBytes(bytes, "text/html")
    const result = await parseHtmlMeta(html, "https://www.svensktkosttillskott.se/core-vitamins-man")
    expect(result).toMatchObject({
      title: "Core Vitamins Man | Multivitamin för män",
      description: "I Core Vitamins Man får du bland annat vitamin C, zink och extrakt från frukt och bär.",
      siteName: "Svenskt Kosttillskott",
    })
    expect(result.title).not.toContain("\uFFFD")
    expect(result.description).not.toContain("\uFFFD")
  })
})

describe("parseHtmlMeta", () => {
  const baseUrl = "https://example.com/page"

  test("extracts OpenGraph tags", async () => {
    const html = `
      <html><head>
        <meta property="og:title" content="Test Title">
        <meta property="og:description" content="Test description text">
        <meta property="og:image" content="https://example.com/image.jpg">
        <meta property="og:site_name" content="Example Site">
      </head></html>
    `
    const result = await parseHtmlMeta(html, baseUrl)
    expect(result).toMatchObject({
      title: "Test Title",
      description: "Test description text",
      imageUrl: "https://example.com/image.jpg",
      siteName: "Example Site",
      contentType: "website",
      status: "completed",
    })
  })

  test("falls back to <title> tag", async () => {
    const html = `
      <html><head>
        <title>Page Title</title>
      </head></html>
    `
    const result = await parseHtmlMeta(html, baseUrl)
    expect(result.title).toBe("Page Title")
  })

  test("ignores <title> elements inside inline SVGs (githubstatus.com)", async () => {
    const html = `
      <html><head>
        <title>GitHub Status</title>
        <meta name="description" content="Welcome to GitHub's home for real-time and historical data on system performance.">
      </head><body>
        <svg><title>GitHub Octicon logo</title></svg>
        <svg><title>GitHub text logo</title></svg>
        <svg><title>GitHub X</title></svg>
      </body></html>
    `
    const result = await parseHtmlMeta(html, "https://www.githubstatus.com/")
    expect(result.title).toBe("GitHub Status")
  })

  test("og:* tags take priority over twitter:* tags", async () => {
    const html = `
      <html><head>
        <meta property="og:title" content="OG Title">
        <meta name="twitter:title" content="Twitter Title">
        <meta property="og:description" content="OG Description">
        <meta name="twitter:description" content="Twitter Description">
      </head></html>
    `
    const result = await parseHtmlMeta(html, baseUrl)
    expect(result.title).toBe("OG Title")
    expect(result.description).toBe("OG Description")
  })
})

describe("extractOEmbedDescription", () => {
  test("extracts readable text from X/Twitter oEmbed blockquote HTML", () => {
    const html =
      '<blockquote class="twitter-tweet"><p lang="en" dir="ltr">closing what&#39;s fixed was the pre-clean. <a href="https://t.co/YYNEbg7Q79">https://t.co/YYNEbg7Q79</a></p>&mdash; Peter</blockquote>'

    const description = extractOEmbedDescription(html)

    expect(description).toContain("closing what's fixed was the pre-clean.")
    expect(description).toContain("https://t.co/YYNEbg7Q79")
    expect(description).not.toContain("<a")
  })
})

function streamingHtmlResponse(chunks: string[]): Response {
  const encoder = new TextEncoder()
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk))
      controller.close()
    },
  })
  return new Response(stream, { status: 200, headers: { "content-type": "text/html; charset=utf-8" } })
}

const noopFaviconService = { ensureForPage: mock(async () => {}) } as any

function pendingServiceMock(id: string, url: string, completePreviewsAndPublish: ReturnType<typeof mock>) {
  return {
    extractAndCreatePending: mock(async () => [{ id, url }]),
    getPreviewById: mock(async () => ({
      id,
      workspaceId: "ws_123",
      url,
      normalizedUrl: url,
      title: null,
      description: null,
      imageUrl: null,
      faviconUrl: null,
      siteName: null,
      contentType: "website",
      status: "pending",
      previewType: null,
      previewData: null,
      targetWorkspaceId: null,
      targetStreamId: null,
      targetMessageId: null,
      fetchedAt: null,
      expiresAt: null,
      createdAt: new Date("2026-07-01T10:00:00.000Z"),
    })),
    completePreviewsAndPublish,
    replacePreviewsForMessage: mock(async () => []),
    publishEmptyPreviews: mock(async () => {}),
  } as any
}

describe("fetchGenericMetadata", () => {
  afterEach(() => mock.restore())

  test("should fail without using the body when a redirect lands on a blocked internal URL", async () => {
    spyOn(globalThis, "fetch").mockImplementation((async () => {
      const response = new Response(`<html><head><title>instance credentials</title></head></html>`, {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
      })
      Object.defineProperty(response, "url", { value: "http://169.254.169.254/latest/meta-data/" })
      return response
    }) as unknown as typeof fetch)

    const result = await fetchGenericMetadata("https://redirector.example.com/go")

    expect({ status: result.status, title: result.title }).toEqual({ status: "failed", title: undefined })
  })

  test("should fetch a share link without its fragment, which can hold a decryption key", async () => {
    const requested: string[] = []
    spyOn(globalThis, "fetch").mockImplementation((async (input: RequestInfo | URL) => {
      requested.push(String(input))
      throw new Error("Unable to connect")
    }) as unknown as typeof fetch)

    const result = await fetchGenericMetadata("https://share.example.com/s/abc?lang=en#synthetic-key")

    expect(result.status).toBe("failed")
    expect(requested).toEqual(["https://share.example.com/s/abc?lang=en"])
  })

  const realFetch = globalThis.fetch
  const linkWithCode = "https://app.example.com/device?code=synthetic-code"
  test.each([
    [
      "the page redirects to an app scheme",
      async () => {
        using server = Bun.serve({
          port: 0,
          fetch: () => new Response(null, { status: 302, headers: { Location: "exampleapp://callback" } }),
        })
        return await realFetch(new URL("/device?code=synthetic-code", server.url))
      },
      { errorCode: "UnsupportedRedirectProtocol" },
    ],
    ["the page answers with an error", async () => new Response(null, { status: 503 }), { status: 503 }],
    [
      "the page redirects to a blocked address",
      async () => {
        const response = new Response(null)
        Object.defineProperty(response, "url", { value: "http://127.0.0.1/internal?code=synthetic-code" })
        return response
      },
      { finalHost: "127.0.0.1" },
    ],
  ])("should log the host but not the link's query when %s", async (_case, respond, logged) => {
    const lines: string[] = []
    addLogDestination({ level: "warn", stream: { write: (line) => void lines.push(line) } })
    spyOn(globalThis, "fetch").mockImplementation(respond as unknown as typeof fetch)

    await fetchGenericMetadata(linkWithCode)

    expect(lines).toHaveLength(1)
    expect(JSON.parse(lines[0])).toMatchObject({ host: "app.example.com", ...logged })
    expect(lines[0]).not.toContain("synthetic-code")
  })
})

describe("createLinkPreviewWorker", () => {
  const originalFetch = globalThis.fetch

  afterEach(() => {
    globalThis.fetch = originalFetch
    mock.restore()
  })

  test("captures metadata streamed into <body> after </head> (Next.js App Router)", async () => {
    const headChunk =
      `<html><head><link rel="preload" href="/_next/static/x.js"/>` +
      `<meta name="theme-color" content="#141413"/></head>` +
      `<body><header>nav</header><main>article body</main>`
    const metaChunk =
      `<title>Introducing Claude Opus 4.8 \\ Anthropic</title>` +
      `<meta name="description" content="Our latest model, Claude Opus 4.8, is an upgrade.">` +
      `<meta property="og:title" content="Introducing Claude Opus 4.8">` +
      `<meta property="og:description" content="Our latest model, Claude Opus 4.8, is an upgrade.">` +
      `<meta property="og:image" content="https://cdn.example.com/opus.jpg">` +
      `<meta property="og:site_name" content="Anthropic">` +
      `</body></html>`

    const fetchMock = mock(async () => streamingHtmlResponse([headChunk, metaChunk]))
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const completePreviewsAndPublish = mock(async () => {})
    const worker = createLinkPreviewWorker({
      linkFaviconService: noopFaviconService,
      linkPreviewService: {
        extractAndCreatePending: mock(async () => [
          { id: "lp_900", url: "https://www.anthropic.com/news/claude-opus-4-8" },
        ]),
        getPreviewById: mock(async () => ({
          id: "lp_900",
          workspaceId: "ws_123",
          url: "https://www.anthropic.com/news/claude-opus-4-8",
          normalizedUrl: "https://www.anthropic.com/news/claude-opus-4-8",
          title: null,
          description: null,
          imageUrl: null,
          faviconUrl: null,
          siteName: null,
          contentType: "website",
          status: "pending",
          previewType: null,
          previewData: null,
          targetWorkspaceId: null,
          targetStreamId: null,
          targetMessageId: null,
          fetchedAt: null,
          expiresAt: null,
          createdAt: new Date("2026-05-29T10:00:00.000Z"),
        })),
        completePreviewsAndPublish,
        replacePreviewsForMessage: mock(async () => []),
        publishEmptyPreviews: mock(async () => {}),
      } as any,
      workspaceIntegrationService: {
        getGithubClient: mock(async () => null),
      } as any,
    })

    await worker({
      id: "job_900",
      name: "link_preview.extract",
      data: {
        workspaceId: "ws_123",
        streamId: "stream_123",
        messageId: "msg_900",
        contentJson: parseMarkdown("https://www.anthropic.com/news/claude-opus-4-8"),
      },
    })

    expect(completePreviewsAndPublish).toHaveBeenCalledWith(
      "ws_123",
      "stream_123",
      "msg_900",
      [
        expect.objectContaining({
          id: "lp_900",
          skipped: false,
          overwrite: false,
          metadata: expect.objectContaining({
            title: "Introducing Claude Opus 4.8",
            description: "Our latest model, Claude Opus 4.8, is an upgrade.",
            imageUrl: "https://cdn.example.com/opus.jpg",
            siteName: "Anthropic",
            status: "completed",
          }),
        }),
      ],
      { forcePublish: undefined }
    )
  })

  test("marks non-2xx fetches as failed-and-retryable instead of caching the error page", async () => {
    const fetchMock = mock(
      async () =>
        new Response("<html><head><title>Service Unavailable</title></head></html>", {
          status: 503,
          headers: { "content-type": "text/html; charset=utf-8" },
        })
    )
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const completePreviewsAndPublish = mock(async () => {})
    const worker = createLinkPreviewWorker({
      linkFaviconService: noopFaviconService,
      linkPreviewService: {
        extractAndCreatePending: mock(async () => [{ id: "lp_503", url: "https://blocked.example.com/page" }]),
        getPreviewById: mock(async () => ({
          id: "lp_503",
          workspaceId: "ws_123",
          url: "https://blocked.example.com/page",
          normalizedUrl: "https://blocked.example.com/page",
          title: null,
          description: null,
          imageUrl: null,
          faviconUrl: null,
          siteName: null,
          contentType: "website",
          status: "pending",
          previewType: null,
          previewData: null,
          targetWorkspaceId: null,
          targetStreamId: null,
          targetMessageId: null,
          fetchedAt: null,
          expiresAt: null,
          createdAt: new Date("2026-05-29T10:00:00.000Z"),
        })),
        completePreviewsAndPublish,
        replacePreviewsForMessage: mock(async () => []),
        publishEmptyPreviews: mock(async () => {}),
      } as any,
      workspaceIntegrationService: {
        getGithubClient: mock(async () => null),
      } as any,
    })

    await worker({
      id: "job_503",
      name: "link_preview.extract",
      data: {
        workspaceId: "ws_123",
        streamId: "stream_123",
        messageId: "msg_503",
        contentJson: parseMarkdown("https://blocked.example.com/page"),
      },
    })

    expect(completePreviewsAndPublish).toHaveBeenCalledWith(
      "ws_123",
      "stream_123",
      "msg_503",
      [expect.objectContaining({ id: "lp_503", metadata: expect.objectContaining({ status: "failed" }) })],
      { forcePublish: undefined }
    )
  })

  test("keeps existing rich GitHub previews when refresh falls back from GitHub", async () => {
    const fetchMock = mock(async () => {
      throw new Error("generic fetch should not run when rich preview data already exists")
    })
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const completePreviewsAndPublish = mock(async () => {})
    const worker = createLinkPreviewWorker({
      linkFaviconService: noopFaviconService,
      linkPreviewService: {
        extractAndCreatePending: mock(async () => [
          { id: "lp_123", url: "https://github.com/octocat/hello-world/pull/42" },
        ]),
        getPreviewById: mock(async () => ({
          id: "lp_123",
          workspaceId: "ws_123",
          url: "https://github.com/octocat/hello-world/pull/42",
          normalizedUrl: "https://github.com/octocat/hello-world/pull/42",
          title: "PR #42: Ship the thing",
          description: "Open",
          imageUrl: null,
          faviconUrl: "https://github.com/favicon.ico",
          siteName: "GitHub",
          contentType: "website",
          status: "completed",
          previewType: GitHubPreviewTypes.PR,
          previewData: {
            type: GitHubPreviewTypes.PR,
            url: "https://github.com/octocat/hello-world/pull/42",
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
              author: { login: "kris", avatarUrl: null },
              baseBranch: "main",
              headBranch: "feature",
              additions: 1,
              deletions: 1,
              reviewStatusSummary: {
                approvals: 0,
                changesRequested: 0,
                comments: 0,
                pendingReviewers: 0,
              },
              createdAt: "2026-04-07T10:00:00.000Z",
              updatedAt: "2026-04-07T10:00:00.000Z",
            },
            fetchedAt: "2026-04-07T10:00:00.000Z",
          },
          targetWorkspaceId: null,
          targetStreamId: null,
          targetMessageId: null,
          fetchedAt: new Date("2026-04-07T10:00:00.000Z"),
          expiresAt: new Date("2026-04-07T10:05:00.000Z"),
          createdAt: new Date("2026-04-07T10:00:00.000Z"),
        })),
        completePreviewsAndPublish,
        replacePreviewsForMessage: mock(async () => []),
        publishEmptyPreviews: mock(async () => {}),
      } as any,
      workspaceIntegrationService: {
        getGithubClient: mock(async () => null),
      } as any,
    })

    await worker({
      id: "job_123",
      name: "link_preview.extract",
      data: {
        workspaceId: "ws_123",
        streamId: "stream_123",
        messageId: "msg_123",
        contentJson: parseMarkdown("https://github.com/octocat/hello-world/pull/42"),
      },
    })

    expect(fetchMock).not.toHaveBeenCalled()
    expect(completePreviewsAndPublish).toHaveBeenCalledWith(
      "ws_123",
      "stream_123",
      "msg_123",
      [{ id: "lp_123", skipped: true }],
      { forcePublish: undefined }
    )
  })

  test("enriches X oEmbed previews with page image metadata when thumbnail is missing", async () => {
    const fetchMock = mock(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString()

      if (url.startsWith("https://publish.twitter.com/oembed")) {
        return new Response(
          JSON.stringify({
            provider_name: "Twitter",
            author_name: "Peter Steinberger",
            html: '<blockquote class="twitter-tweet"><p lang="en" dir="ltr">tweet text</p></blockquote>',
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }

      if (url.startsWith("https://x.com/steipete/status/2047957234664030380")) {
        const headers = new Headers(init?.headers)
        expect(headers.get("User-Agent")).toBe("Twitterbot/1.0")
        return new Response(
          '<html><head><meta name="twitter:image" content="https://pbs.twimg.com/media/abc123.jpg"></head></html>',
          { status: 200, headers: { "content-type": "text/html; charset=utf-8" } }
        )
      }

      throw new Error(`Unexpected fetch URL: ${url}`)
    })
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const completePreviewsAndPublish = mock(async () => {})
    const worker = createLinkPreviewWorker({
      linkFaviconService: noopFaviconService,
      linkPreviewService: {
        extractAndCreatePending: mock(async () => [
          { id: "lp_123", url: "https://x.com/steipete/status/2047957234664030380" },
        ]),
        getPreviewById: mock(async () => ({
          id: "lp_123",
          workspaceId: "ws_123",
          url: "https://x.com/steipete/status/2047957234664030380",
          normalizedUrl: "https://x.com/steipete/status/2047957234664030380",
          title: null,
          description: null,
          imageUrl: null,
          faviconUrl: null,
          siteName: null,
          contentType: "website",
          status: "pending",
          previewType: null,
          previewData: null,
          targetWorkspaceId: null,
          targetStreamId: null,
          targetMessageId: null,
          fetchedAt: null,
          expiresAt: null,
          createdAt: new Date("2026-04-25T10:00:00.000Z"),
        })),
        completePreviewsAndPublish,
        replacePreviewsForMessage: mock(async () => []),
        publishEmptyPreviews: mock(async () => {}),
      } as any,
      workspaceIntegrationService: {
        getGithubClient: mock(async () => null),
      } as any,
    })

    await worker({
      id: "job_123",
      name: "link_preview.extract",
      data: {
        workspaceId: "ws_123",
        streamId: "stream_123",
        messageId: "msg_123",
        contentJson: parseMarkdown("https://x.com/steipete/status/2047957234664030380"),
      },
    })

    expect(completePreviewsAndPublish).toHaveBeenCalledWith(
      "ws_123",
      "stream_123",
      "msg_123",
      [
        expect.objectContaining({
          id: "lp_123",
          skipped: false,
          overwrite: false,
          metadata: expect.objectContaining({
            title: "Peter Steinberger",
            description: "tweet text",
            imageUrl: "https://pbs.twimg.com/media/abc123.jpg",
            siteName: "Twitter",
            status: "completed",
          }),
        }),
      ],
      { forcePublish: undefined }
    )
  })

  test("classifies a YouTube link as a video preview with an embed URL built from the parsed id", async () => {
    const fetchMock = mock(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString()
      if (url.startsWith("https://www.youtube.com/oembed")) {
        return new Response(
          JSON.stringify({
            title: "Never Gonna Give You Up",
            author_name: "Rick Astley",
            provider_name: "YouTube",
            thumbnail_url: "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg",
            width: 480,
            height: 270,
            html: '<iframe src="https://evil.example.com/steal"></iframe>',
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
      throw new Error(`Unexpected fetch URL: ${url}`)
    })
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const completePreviewsAndPublish = mock(async () => {})
    const url = "https://www.youtube.com/watch?v=dQw4w9WgXcQ"
    const worker = createLinkPreviewWorker({
      linkFaviconService: noopFaviconService,
      linkPreviewService: pendingServiceMock("lp_yt", url, completePreviewsAndPublish),
      workspaceIntegrationService: { getGithubClient: mock(async () => null) } as any,
    })

    await worker({
      id: "job_yt",
      name: "link_preview.extract",
      data: { workspaceId: "ws_123", streamId: "stream_123", messageId: "msg_yt", contentJson: parseMarkdown(url) },
    })

    expect(completePreviewsAndPublish).toHaveBeenCalledWith(
      "ws_123",
      "stream_123",
      "msg_yt",
      [
        expect.objectContaining({
          id: "lp_yt",
          skipped: false,
          metadata: expect.objectContaining({
            contentType: "video",
            previewType: "video",
            imageUrl: "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg",
            previewData: expect.objectContaining({
              provider: "youtube",
              videoId: "dQw4w9WgXcQ",
              embedUrl: "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ",
              authorName: "Rick Astley",
            }),
          }),
        }),
      ],
      { forcePublish: undefined }
    )
  })

  test("refetches an expired video preview instead of freezing it past its TTL", async () => {
    const fetchMock = mock(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString()
      if (url.startsWith("https://www.youtube.com/oembed")) {
        return new Response(
          JSON.stringify({
            title: "Refreshed Title",
            provider_name: "YouTube",
            thumbnail_url: "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg",
            width: 480,
            height: 270,
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
      throw new Error(`Unexpected fetch URL: ${url}`)
    })
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const completePreviewsAndPublish = mock(async () => {})
    const url = "https://www.youtube.com/watch?v=dQw4w9WgXcQ"
    const worker = createLinkPreviewWorker({
      linkFaviconService: noopFaviconService,
      linkPreviewService: {
        extractAndCreatePending: mock(async () => [{ id: "lp_ttl", url }]),
        getPreviewById: mock(async () => ({
          id: "lp_ttl",
          workspaceId: "ws_123",
          url,
          normalizedUrl: url,
          title: "Stale Title",
          description: null,
          imageUrl: "https://i.ytimg.com/vi/dQw4w9WgXcQ/old.jpg",
          faviconUrl: null,
          siteName: "YouTube",
          contentType: "video",
          status: "completed",
          previewType: "video",
          previewData: null,
          targetWorkspaceId: null,
          targetStreamId: null,
          targetMessageId: null,
          fetchedAt: new Date("2026-06-01T10:00:00.000Z"),
          expiresAt: new Date("2026-06-02T10:00:00.000Z"),
          createdAt: new Date("2026-06-01T10:00:00.000Z"),
        })),
        completePreviewsAndPublish,
        replacePreviewsForMessage: mock(async () => []),
        publishEmptyPreviews: mock(async () => {}),
      } as any,
      workspaceIntegrationService: { getGithubClient: mock(async () => null) } as any,
    })

    await worker({
      id: "job_ttl",
      name: "link_preview.extract",
      data: { workspaceId: "ws_123", streamId: "stream_123", messageId: "msg_ttl", contentJson: parseMarkdown(url) },
    })

    expect(fetchMock).toHaveBeenCalled()
    expect(completePreviewsAndPublish).toHaveBeenCalledWith(
      "ws_123",
      "stream_123",
      "msg_ttl",
      [
        expect.objectContaining({
          id: "lp_ttl",
          skipped: false,
          overwrite: true,
          metadata: expect.objectContaining({
            contentType: "video",
            title: "Refreshed Title",
            previewData: expect.objectContaining({ embedUrl: "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ" }),
          }),
        }),
      ],
      { forcePublish: undefined }
    )
  })

  function redditServiceMock(url: string, completePreviewsAndPublish: ReturnType<typeof mock>) {
    return {
      extractAndCreatePending: mock(async () => [{ id: "lp_reddit", url }]),
      getPreviewById: mock(async () => ({
        id: "lp_reddit",
        workspaceId: "ws_123",
        url,
        normalizedUrl: url,
        title: null,
        description: null,
        imageUrl: null,
        faviconUrl: null,
        siteName: null,
        contentType: "website",
        status: "pending",
        previewType: null,
        previewData: null,
        targetWorkspaceId: null,
        targetStreamId: null,
        targetMessageId: null,
        fetchedAt: null,
        expiresAt: null,
        createdAt: new Date("2026-06-15T10:00:00.000Z"),
      })),
      completePreviewsAndPublish,
      replacePreviewsForMessage: mock(async () => []),
      publishEmptyPreviews: mock(async () => {}),
    } as any
  }

  test("marks Reddit failed instead of caching the 'Please wait for verification' interstitial", async () => {
    const url = "https://www.reddit.com/r/ClaudeAI/comments/1u6tbhl/the_agent_sdk_credit/"
    const fetchMock = mock(
      async () =>
        new Response("<html><head><title>Reddit - Please wait for verification</title></head></html>", {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
        })
    )
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const completePreviewsAndPublish = mock(async () => {})
    const worker = createLinkPreviewWorker({
      linkFaviconService: noopFaviconService,
      linkPreviewService: redditServiceMock(url, completePreviewsAndPublish),
      workspaceIntegrationService: { getGithubClient: mock(async () => null) } as any,
    })

    await worker({
      id: "job_reddit_wall",
      name: "link_preview.extract",
      data: { workspaceId: "ws_123", streamId: "stream_123", messageId: "msg_reddit", contentJson: parseMarkdown(url) },
    })

    expect(completePreviewsAndPublish).toHaveBeenCalledWith(
      "ws_123",
      "stream_123",
      "msg_reddit",
      [expect.objectContaining({ id: "lp_reddit", metadata: expect.objectContaining({ status: "failed" }) })],
      { forcePublish: undefined }
    )
  })
})

describe("createLinkPreviewWorker favicon cache", () => {
  const url = "https://blog.example.com/post"
  const html = '<html><head><title>Post</title><link rel="icon" href="/static/icon.png"></head><body></body></html>'

  afterEach(() => {
    mock.restore()
  })

  const job = {
    id: "job_fav",
    name: "link_preview.extract",
    data: { workspaceId: "ws_123", streamId: "stream_123", messageId: "msg_fav", contentJson: parseMarkdown(url) },
  } as any

  test("should ensure the host favicon with the page url and candidate before publishing when hydration completes", async () => {
    spyOn(globalThis, "fetch").mockImplementation(
      (async () =>
        new Response(html, {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
        })) as unknown as typeof fetch
    )
    const order: string[] = []
    const ensureForPage = mock(async (_workspaceId: string, _pageUrl: string, _declaredIconUrl: string | null) => {
      order.push("ensure")
    })
    const completePreviewsAndPublish = mock(async () => {
      order.push("publish")
    })
    const worker = createLinkPreviewWorker({
      linkPreviewService: pendingServiceMock("lp_fav", url, completePreviewsAndPublish),
      linkFaviconService: { ensureForPage } as any,
      workspaceIntegrationService: { getGithubClient: mock(async () => null) } as any,
    })

    await worker(job)

    expect({ calls: ensureForPage.mock.calls, order }).toEqual({
      calls: [["ws_123", url, "https://blog.example.com/static/icon.png"]],
      order: ["ensure", "publish"],
    })
  })
})
