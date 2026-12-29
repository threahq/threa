import { describe, it, expect, mock, afterEach, beforeEach, spyOn } from "bun:test"
import * as dns from "dns/promises"
import { createReadUrlTool } from "./read-url-tool"
import { protectToolOutputText } from "../runtime/tool-trust-boundary"
import { MAX_SINGLE_MESSAGE_CHARS } from "../runtime/truncation"

describe("read-url-tool", () => {
  const originalFetch = globalThis.fetch
  let dnsResolve4Spy: ReturnType<typeof spyOn>
  let dnsResolve6Spy: ReturnType<typeof spyOn>

  beforeEach(() => {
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
    const pngBytes = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M8AAAMCAQDeY7HoAAAAAElFTkSuQmCC",
      "base64"
    )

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

    it.each([401, 403])("should not try a browser when a site answers %i", async (status) => {
      routeFetch({ "https://example.com/refused": { status, type: "text/html", body: "No" } })
      const browser = fakeBrowser(async () => "# Refused\n\nThe article.")

      const parsed = await read("https://example.com/refused", { pageBrowser: browser.pageBrowser })

      expect({ error: parsed.error, reads: browser.reads }).toEqual({
        error: expect.stringContaining(`Failed to fetch URL: ${status}`),
        reads: [],
      })
    })

    it("should read a page in a browser when it is too busy for a plain request", async () => {
      routeFetch({ "https://example.com/walled": { status: 503, type: "text/html", body: "Busy" } })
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

  describe("guardian review of assistant-built URLs", () => {
    const messages = [{ role: "user" as const, content: "hi" }]
    const concernOpts = { toolCallId: "test", messages }

    it("should declare no review hook when no urlNeedsReview is given", () => {
      expect(createReadUrlTool().config.guardianConcern).toBeUndefined()
    })

    it("should ask for fetch_egress review when the predicate says the URL needs review", async () => {
      const urlNeedsReview = mock(() => true)
      const tool = createReadUrlTool({ urlNeedsReview })
      expect(await tool.config.guardianConcern!({ url: "https://example.com/a" }, concernOpts)).toBe("fetch_egress")
      expect(urlNeedsReview).toHaveBeenCalledWith("https://example.com/a", messages)
    })

    it("should skip review when the predicate says the URL needs none", async () => {
      const tool = createReadUrlTool({ urlNeedsReview: () => false })
      expect(await tool.config.guardianConcern!({ url: "https://example.com/a" }, concernOpts)).toBeNull()
    })

    it("should skip review when a later part of an already cached long page is asked for", async () => {
      globalThis.fetch = mock(() =>
        Promise.resolve({
          ok: true,
          status: 200,
          headers: new Headers({ "content-type": "text/plain" }),
          text: () => Promise.resolve("line of text\n".repeat(20000)),
        } as Response)
      ) as unknown as typeof fetch
      const url = "https://example.com/long"
      const tool = createReadUrlTool({ urlNeedsReview: () => true })
      const { output } = await tool.config.execute({ url }, toolOpts)
      expect(JSON.parse(output).parts).toBeGreaterThan(1)

      expect(await tool.config.guardianConcern!({ url, part: 2 }, concernOpts)).toBeNull()
      expect(await tool.config.guardianConcern!({ url }, concernOpts)).toBe("fetch_egress")
    })
  })

  describe("long pages", () => {
    const textResponse = (body: string) =>
      mock(() =>
        Promise.resolve({
          ok: true,
          status: 200,
          headers: new Headers({ "content-type": "text/plain" }),
          text: () => Promise.resolve(body),
        } as Response)
      ) as unknown as typeof fetch

    const longText = (chars: number, line: string) => {
      let text = ""
      for (let i = 0; text.length < chars; i++) text += `${i} ${line}\n`
      return text.slice(0, chars)
    }

    const wrappedChars = (output: string) =>
      Math.max(
        protectToolOutputText(output, { injectionScreen: "suspect" }).length,
        protectToolOutputText(output, { injectionScreen: "unjudged" }).length
      )

    async function readAllParts(url: string, body: string) {
      const fetchMock = textResponse(body)
      globalThis.fetch = fetchMock
      const tool = createReadUrlTool()
      const { output: first } = await tool.config.execute({ url }, toolOpts)
      const parts: number = JSON.parse(first).parts ?? 1
      const rest = await Promise.all(
        Array.from({ length: parts - 1 }, (_, i) => tool.config.execute({ url, part: i + 2 }, toolOpts))
      )
      return { outputs: [first, ...rest.map((result) => result.output)], fetchMock }
    }

    it("should read a long page completely with one fetch when requesting every part together", async () => {
      const body = longText(137000, "Section text of a long synthetic RFC document.")
      const { outputs, fetchMock } = await readAllParts("https://example.com/rfc", body)

      const parts = outputs.map((output) => JSON.parse(output))
      expect(parts.length).toBeGreaterThan(1)
      expect(parts.map((part) => part.content).join("")).toBe(body)
      expect(parts.every((part) => part.totalChars === body.length && part.parts === parts.length)).toBe(true)
      expect(parts.map((part) => part.part)).toEqual(parts.map((_, i) => i + 1))
      expect(Object.keys(parts[0])).toEqual(["url", "title", "via", "totalChars", "part", "parts", "content"])
      expect(parts.slice(0, -1).every((part) => part.content.endsWith("\n"))).toBe(true)
      expect(fetchMock).toHaveBeenCalledTimes(1)
    })

    it("should keep every part within the tool output limit when text is full of quotes and newlines", async () => {
      const body = longText(137000, '"quoted" \\ "more"\n\t"x"')
      const { outputs } = await readAllParts("https://example.com/quotes", body)

      expect(outputs.every((output) => wrappedChars(output) <= MAX_SINGLE_MESSAGE_CHARS)).toBe(true)
      expect(outputs.map((output) => JSON.parse(output).content).join("")).toBe(body)
    })

    it("should return a short page without paging fields", async () => {
      globalThis.fetch = textResponse("Short page.")
      const tool = createReadUrlTool()
      const { output } = await tool.config.execute({ url: "https://example.com/short" }, toolOpts)

      expect(JSON.parse(output)).toEqual({
        url: "https://example.com/short",
        title: "Untitled",
        content: "Short page.",
        via: "text",
      })
    })

    it("should return an error with the part count when part is past the last part", async () => {
      globalThis.fetch = textResponse("Short page.")
      const tool = createReadUrlTool()
      const { output } = await tool.config.execute({ url: "https://example.com/short", part: 2 }, toolOpts)
      const parsed = JSON.parse(output)

      expect(parsed.error).toBeDefined()
      expect(parsed.parts).toBe(1)
      expect(parsed.totalChars).toBe(11)
      expect(parsed.content).toBeUndefined()
    })

    it("should reassemble pages with no newlines, surrogate pairs, or exactly one part of text", async () => {
      const bodies = ["x".repeat(137000), "a" + "😀".repeat(70000), "é".repeat(40000)]
      for (const body of bodies) {
        const { outputs } = await readAllParts("https://example.com/edge", body)
        const contents = outputs.map((output) => JSON.parse(output).content)
        expect(contents.join("")).toBe(body)
        expect(contents.every((content) => !/^[\udc00-\udfff]|[\ud800-\udbff]$/.test(content))).toBe(true)
      }
    })

    it("should page a short page whose escaped output would exceed the limit", async () => {
      const body = '"'.repeat(30000)
      const { outputs } = await readAllParts("https://example.com/escaped", body)

      expect(outputs.length).toBeGreaterThan(1)
      expect(outputs.every((output) => wrappedChars(output) <= MAX_SINGLE_MESSAGE_CHARS)).toBe(true)
      expect(outputs.map((output) => JSON.parse(output).content).join("")).toBe(body)
    })

    it("should stay under the single-message cut after the trust boundary is added", async () => {
      const body = longText(137000, '"quoted" \\ "more"\n\t"x"')
      const { outputs } = await readAllParts("https://example.com/boundary", body)

      for (const output of outputs) {
        expect(protectToolOutputText(output, { injectionScreen: "suspect" }).length).toBeLessThan(
          MAX_SINGLE_MESSAGE_CHARS
        )
      }
    })

    it("should keep every part under the tool-result cut when redaction lengthens the text", async () => {
      const body = "token=a ".repeat(20000)
      const { outputs } = await readAllParts("https://example.com/tokens", body)

      expect(outputs.length).toBeGreaterThan(1)
      expect(outputs.every((output) => wrappedChars(output) <= MAX_SINGLE_MESSAGE_CHARS)).toBe(true)
      expect(outputs.map((output) => JSON.parse(output).content).join("")).toBe(body)
    })

    it("should serve later parts from the newest read when the same URL is read again", async () => {
      const url = "https://example.com/changing"
      const bodyA = longText(137000, "first version")
      const bodyB = longText(137000, "second version of the page")
      let body = bodyA
      const fetchMock = mock(() =>
        Promise.resolve({
          ok: true,
          status: 200,
          headers: new Headers({ "content-type": "text/plain" }),
          text: () => Promise.resolve(body),
        } as Response)
      )
      globalThis.fetch = fetchMock as unknown as typeof fetch
      const tool = createReadUrlTool()

      await tool.config.execute({ url }, toolOpts)
      body = bodyB
      const first = JSON.parse((await tool.config.execute({ url }, toolOpts)).output)
      const second = JSON.parse((await tool.config.execute({ url, part: 2 }, toolOpts)).output)

      expect(bodyB.startsWith(first.content + second.content)).toBe(true)
      expect(fetchMock).toHaveBeenCalledTimes(2)
    })

    it("should forget the parts of a long page when a new read of the URL fits in one part", async () => {
      const url = "https://example.com/shrinking"
      let body = longText(137000, "long version")
      const fetchMock = mock(() =>
        Promise.resolve({
          ok: true,
          status: 200,
          headers: new Headers({ "content-type": "text/plain" }),
          text: () => Promise.resolve(body),
        } as Response)
      )
      globalThis.fetch = fetchMock as unknown as typeof fetch
      const tool = createReadUrlTool()

      await tool.config.execute({ url }, toolOpts)
      body = "short version"
      await tool.config.execute({ url }, toolOpts)
      const second = JSON.parse((await tool.config.execute({ url, part: 2 }, toolOpts)).output)

      expect(second).toMatchObject({ url, parts: 1, totalChars: body.length })
      expect(second.error).toBeDefined()
      expect(second.content).toBeUndefined()
    })

    it("should fetch once for a part read of a URL it has not read, and keep at most four pages", async () => {
      const body = longText(137000, "line")
      const fetchMock = textResponse(body)
      globalThis.fetch = fetchMock
      const tool = createReadUrlTool()

      const second = JSON.parse(
        (await tool.config.execute({ url: "https://example.com/p0", part: 2 }, toolOpts)).output
      )
      expect(second.part).toBe(2)
      expect(body.includes(second.content)).toBe(true)
      expect(fetchMock).toHaveBeenCalledTimes(1)

      for (let i = 1; i <= 4; i++) await tool.config.execute({ url: `https://example.com/p${i}` }, toolOpts)
      expect(fetchMock).toHaveBeenCalledTimes(5)
      await tool.config.execute({ url: "https://example.com/p4", part: 2 }, toolOpts)
      expect(fetchMock).toHaveBeenCalledTimes(5)
      await tool.config.execute({ url: "https://example.com/p0", part: 2 }, toolOpts)
      expect(fetchMock).toHaveBeenCalledTimes(6)
    })

    it("should treat part 1 on JSON like no part and reject a later part", async () => {
      const jsonResponse = () =>
        Promise.resolve({
          ok: true,
          status: 200,
          headers: new Headers({ "content-type": "application/json" }),
          text: () => Promise.resolve('{"a":1}'),
        } as Response)
      globalThis.fetch = mock(jsonResponse) as unknown as typeof fetch
      const tool = createReadUrlTool()

      const plain = (await tool.config.execute({ url: "https://example.com/j" }, toolOpts)).output
      const zero = (await tool.config.execute({ url: "https://example.com/j", part: 1 }, toolOpts)).output
      const positive = JSON.parse(
        (await tool.config.execute({ url: "https://example.com/j", part: 2 }, toolOpts)).output
      )
      expect(zero).toBe(plain)
      expect(positive.error).toContain("select")
    })

    it("should record paging in the trace only for paged reads", async () => {
      const body = longText(137000, "line")
      globalThis.fetch = textResponse(body)
      const tool = createReadUrlTool()
      const input = { url: "https://example.com/t", part: 2 }
      const result = await tool.config.execute(input, toolOpts)
      const traced = JSON.parse(tool.config.trace!.formatContent!(input, result))
      const parsed = JSON.parse(result.output)
      expect(traced).toEqual({ url: input.url, part: 2, parts: parsed.parts, totalChars: 137000 })

      globalThis.fetch = textResponse("Short page.")
      const short = await tool.config.execute({ url: "https://example.com/s" }, toolOpts)
      expect(JSON.parse(tool.config.trace!.formatContent!({ url: "https://example.com/s" }, short))).toEqual({
        url: "https://example.com/s",
      })
    })
  })
})
