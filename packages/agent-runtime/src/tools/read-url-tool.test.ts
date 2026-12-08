import { describe, it, expect, mock, afterEach, beforeEach, spyOn } from "bun:test"
import * as dns from "dns/promises"
import { createReadUrlTool } from "./read-url-tool"

describe("read-url-tool", () => {
  const originalFetch = globalThis.fetch
  let dnsResolve4Spy: ReturnType<typeof spyOn>
  let dnsResolve6Spy: ReturnType<typeof spyOn>

  beforeEach(() => {
    // Mock DNS to return public IPs by default (both IPv4 and IPv6)
    dnsResolve4Spy = spyOn(dns, "resolve4").mockResolvedValue(["93.184.216.34"])
    dnsResolve6Spy = spyOn(dns, "resolve6").mockRejectedValue(new Error("No AAAA records"))
  })

  afterEach(() => {
    globalThis.fetch = originalFetch
    dnsResolve4Spy.mockRestore()
    dnsResolve6Spy.mockRestore()
  })

  const toolOpts = { toolCallId: "test" }

  it("should convert HTML to markdown", async () => {
    const html = `
      <!DOCTYPE html>
      <html>
        <head><title>Test Page</title></head>
        <body>
          <h1>Hello World</h1>
          <p>This is a test paragraph.</p>
          <script>console.log('should be removed')</script>
          <style>.hidden { display: none; }</style>
        </body>
      </html>
    `

    globalThis.fetch = mock(() =>
      Promise.resolve({
        ok: true,
        status: 200,
        headers: new Headers({ "content-type": "text/html" }),
        text: () => Promise.resolve(html),
      } as Response)
    ) as unknown as typeof fetch

    const tool = createReadUrlTool()
    const { output } = await tool.config.execute({ url: "https://example.com" }, toolOpts)
    const parsed = JSON.parse(output)

    expect(parsed.url).toBe("https://example.com")
    expect(parsed.title).toBe("Test Page")
    expect(parsed.content).toContain("Hello World")
    expect(parsed.content).toContain("This is a test paragraph")
  })

  describe("image handling", () => {
    // A 1x1 PNG — content is irrelevant, we only assert it round-trips as base64.
    const pngBytes = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M8AAAMCAQDeY7HoAAAAAElFTkSuQmCC",
      "base64"
    )

    // Exact-length copy so the mocked arrayBuffer() carries only the PNG bytes
    // (Buffer.from on small inputs can sit in a shared pool).
    const pngArrayBuffer = pngBytes.buffer.slice(pngBytes.byteOffset, pngBytes.byteOffset + pngBytes.byteLength)

    const imageResponse = (contentType = "image/png", extraHeaders: Record<string, string> = {}) =>
      mock(() =>
        Promise.resolve({
          ok: true,
          status: 200,
          headers: new Headers({ "content-type": contentType, ...extraHeaders }),
          arrayBuffer: () => Promise.resolve(pngArrayBuffer.slice(0)),
        } as unknown as Response)
      ) as unknown as typeof fetch

    it("returns an image URL as a multimodal image block when vision is supported", async () => {
      globalThis.fetch = imageResponse()

      const tool = createReadUrlTool({ supportsVision: true })
      const result = await tool.config.execute({ url: "https://example.com/chart.png" }, toolOpts)

      expect(result.multimodal).toEqual([
        { type: "image", url: `data:image/png;base64,${pngBytes.toString("base64")}` },
      ])
      const parsed = JSON.parse(result.output)
      expect(parsed.kind).toBe("image")
      expect(parsed.mimeType).toBe("image/png")
    })

    it("refuses an image whose declared size exceeds the cap without downloading it", async () => {
      globalThis.fetch = imageResponse("image/png", { "content-length": String(6 * 1024 * 1024) })

      const tool = createReadUrlTool({ supportsVision: true })
      const { output, multimodal } = await tool.config.execute({ url: "https://example.com/huge.png" }, toolOpts)

      expect(multimodal).toBeUndefined()
      expect(JSON.parse(output).error).toContain("too large")
    })

    it("refuses an image whose actual bytes exceed the cap when content-length is absent", async () => {
      // 5 MB + 1 byte; MAX_IMAGE_BYTES is 5 MB. No content-length header, so the
      // second (post-download) size guard is the one that must fire.
      const oversized = new ArrayBuffer(5 * 1024 * 1024 + 1)
      globalThis.fetch = mock(() =>
        Promise.resolve({
          ok: true,
          status: 200,
          headers: new Headers({ "content-type": "image/png" }),
          arrayBuffer: () => Promise.resolve(oversized),
        } as unknown as Response)
      ) as unknown as typeof fetch

      const tool = createReadUrlTool({ supportsVision: true })
      const { output, multimodal } = await tool.config.execute({ url: "https://example.com/sneaky.png" }, toolOpts)

      expect(multimodal).toBeUndefined()
      expect(JSON.parse(output).error).toContain("too large")
    })

    it("omits obviously-internal image URLs from the list", async () => {
      // A page embedding a metadata-endpoint <img> must not surface that URL into
      // model context, even though read_url would later block the fetch itself.
      const html = `<html><head><title>Gallery</title></head><body>
        <img src="http://169.254.169.254/latest/meta-data/">
        <img src="https://cdn.example.com/ok.png">
      </body></html>`
      globalThis.fetch = mock(() =>
        Promise.resolve({
          ok: true,
          status: 200,
          headers: new Headers({ "content-type": "text/html" }),
          text: () => Promise.resolve(html),
        } as Response)
      ) as unknown as typeof fetch

      const tool = createReadUrlTool({ supportsVision: true })
      const { output } = await tool.config.execute({ url: "https://example.com/gallery" }, toolOpts)

      expect(JSON.parse(output).images).toEqual(["https://cdn.example.com/ok.png"])
    })
  })

  it("should return error on HTTP failure", async () => {
    globalThis.fetch = mock(() =>
      Promise.resolve({
        ok: false,
        status: 404,
        statusText: "Not Found",
        headers: new Headers(),
      } as Response)
    ) as unknown as typeof fetch

    const tool = createReadUrlTool()
    const { output } = await tool.config.execute({ url: "https://example.com/missing" }, toolOpts)
    const parsed = JSON.parse(output)

    expect(parsed.error).toContain("Failed to fetch URL: 404 Not Found")
  })

  const jsonResponse = (data: unknown, contentType = "application/json") =>
    mock(() =>
      Promise.resolve({
        ok: true,
        status: 200,
        headers: new Headers({ "content-type": contentType }),
        text: () => Promise.resolve(typeof data === "string" ? data : JSON.stringify(data)),
      } as Response)
    ) as unknown as typeof fetch

  describe("JSON handling", () => {
    it("summarizes large JSON with shape, preview, and a hint instead of truncating", async () => {
      const big = {
        data: {
          items: Array.from({ length: 2000 }, (_, i) => ({ id: `item_${i}`, name: `Name ${i}`, score: i })),
          total: 2000,
        },
      }
      globalThis.fetch = jsonResponse(big)

      const tool = createReadUrlTool()
      const { output } = await tool.config.execute({ url: "https://api.example.com/big" }, toolOpts)
      const parsed = JSON.parse(output)

      expect(parsed.kind).toBe("json")
      expect(parsed.truncated).toBe(true)
      expect(parsed.byteSize).toBeGreaterThan(50000)
      expect(parsed.shape.data.items).toContain("array[2000]")
      expect(parsed.hint).toContain("select")
      // preview keeps a few real items, not the whole array
      expect(parsed.preview.data.items.length).toBeLessThan(10)
      expect(parsed.preview.data.items[0]).toEqual({ id: "item_0", name: "Name 0", score: 0 })
    })

    it("drills into a subtree with a select path", async () => {
      const big = {
        data: {
          items: Array.from({ length: 2000 }, (_, i) => ({ id: `item_${i}` })),
        },
      }
      globalThis.fetch = jsonResponse(big)

      const tool = createReadUrlTool()
      const { output } = await tool.config.execute(
        { url: "https://api.example.com/big", select: ".data.items[0:2]" },
        toolOpts
      )
      const parsed = JSON.parse(output)

      expect(parsed.kind).toBe("json")
      expect(parsed.select).toBe(".data.items[0:2]")
      expect(parsed.content).toEqual([{ id: "item_0" }, { id: "item_1" }])
    })

    it("treats plain text that is actually JSON as JSON", async () => {
      globalThis.fetch = jsonResponse('{"served":"as text/plain"}', "text/plain")

      const tool = createReadUrlTool()
      const { output } = await tool.config.execute({ url: "https://api.example.com/data" }, toolOpts)
      const parsed = JSON.parse(output)

      expect(parsed.kind).toBe("json")
      expect(parsed.content).toEqual({ served: "as text/plain" })
    })
  })

  describe("markdown ladder and browser", () => {
    const LONG_TEXT = "Plenty of readable text on this page. ".repeat(20)
    type Route = { status?: number; type: string; body: string }

    function routeFetch(routes: Record<string, Route>): string[] {
      const requested: string[] = []
      globalThis.fetch = mock((url: string) => {
        requested.push(url)
        const route = routes[url] ?? { status: 404, type: "text/html", body: "not found" }
        const status = route.status ?? 200
        return Promise.resolve(
          new Response(route.body, {
            status,
            statusText: status === 403 ? "Forbidden" : "",
            headers: { "content-type": route.type },
          })
        )
      }) as unknown as typeof fetch
      return requested
    }

    function fakeBrowser(read: (url: string) => Promise<string>) {
      const reads: string[] = []
      return {
        reads,
        pageBrowser: {
          read: (url: string) => {
            reads.push(url)
            return read(url)
          },
        },
      }
    }

    async function read(url: string, params: Parameters<typeof createReadUrlTool>[0] = {}) {
      const { output } = await createReadUrlTool(params).config.execute({ url }, toolOpts)
      return JSON.parse(output)
    }

    it("reads a page that answers with markdown as it is", async () => {
      routeFetch({ "https://example.com/doc": { type: "text/markdown; charset=utf-8", body: "# The Doc\n\nBody." } })

      expect(await read("https://example.com/doc")).toEqual({
        url: "https://example.com/doc",
        title: "The Doc",
        content: "# The Doc\n\nBody.",
        via: "markdown",
      })
    })

    it("never fetches a markdown copy at a private address", async () => {
      const requested = routeFetch({
        "https://example.com/post": {
          type: "text/html",
          body: `<html><head><title>Post</title><link rel="alternate" type="text/markdown" href="http://127.0.0.1/secret.md"></head><body>${LONG_TEXT}</body></html>`,
        },
      })

      const parsed = await read("https://example.com/post")

      expect({ via: parsed.via, requested }).toEqual({
        via: "html",
        requested: ["https://example.com/post", "https://example.com/llms.txt"],
      })
    })

    it("reads a page whose HTML holds no text in a browser", async () => {
      routeFetch({
        "https://app.example.com/": { type: "text/html", body: '<html><body><div id="root"></div></body></html>' },
      })
      const browser = fakeBrowser(async () => "# Rendered App\n\nDrawn by scripts.")

      expect(await read("https://app.example.com/", { pageBrowser: browser.pageBrowser })).toEqual({
        url: "https://app.example.com/",
        title: "Rendered App",
        content: "# Rendered App\n\nDrawn by scripts.",
        via: "browser",
      })
      expect(browser.reads).toEqual(["https://app.example.com/"])
    })

    it("reads a page that refuses a plain request in a browser", async () => {
      routeFetch({ "https://example.com/walled": { status: 403, type: "text/html", body: "Forbidden" } })
      const browser = fakeBrowser(async () => "# Walled\n\nThe article.")

      const parsed = await read("https://example.com/walled", { pageBrowser: browser.pageBrowser })

      expect({ via: parsed.via, title: parsed.title }).toEqual({ via: "browser", title: "Walled" })
    })
  })

  describe("SSRF protection", () => {
    it("should block a private address without requesting it", async () => {
      const fetchSpy = mock(() => Promise.reject(new Error("must not be requested")))
      globalThis.fetch = fetchSpy as unknown as typeof fetch

      const tool = createReadUrlTool()
      const { output } = await tool.config.execute({ url: "http://127.0.0.1:8080/secret" }, toolOpts)
      const parsed = JSON.parse(output)

      expect({ error: parsed.error, requests: fetchSpy.mock.calls.length }).toEqual({
        error: "Access to private or reserved IP addresses is not allowed.",
        requests: 0,
      })
    })
  })
})
