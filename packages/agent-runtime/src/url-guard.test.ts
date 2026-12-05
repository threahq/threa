import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from "bun:test"
import * as dns from "dns/promises"
import { createGuardedReader, fetchWithRedirectValidation, readBytesUpTo, validateUrlWithDns } from "./url-guard"

describe("url-guard", () => {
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

  /** Answers each URL from `routes` and records every request made. */
  function routeFetch(routes: Record<string, () => Response>): string[] {
    const requested: string[] = []
    globalThis.fetch = mock((url: string) => {
      requested.push(url)
      const route = routes[url]
      return route ? Promise.resolve(route()) : Promise.reject(new Error(`unexpected request ${url}`))
    }) as unknown as typeof fetch
    return requested
  }

  function redirect(location: string): () => Response {
    return () => new Response(null, { status: 302, headers: { location } })
  }

  describe("validateUrlWithDns", () => {
    const PRIVATE = "Access to private or reserved IP addresses is not allowed."
    const INTERNAL = "Access to internal hostnames is not allowed."

    it("should refuse literal internal hosts and private or reserved addresses", async () => {
      const urls = [
        "http://localhost/admin",
        "http://localhost./admin",
        "http://127.0.0.1:8080/secret",
        "http://127.0.0.2/admin",
        "http://10.0.0.1/internal",
        "http://192.168.1.1/router",
        "http://172.16.0.1/internal",
        "http://169.254.169.254/latest/meta-data/",
        "http://[::1]/admin",
        "http://[::ffff:127.0.0.1]/admin",
        "http://100.64.0.1/",
        "http://100.100.100.200/latest/meta-data/",
        "http://[100::1]/",
        "http://internal-service.local/api",
        "http://db.internal:5432/",
      ]
      const reasons = await Promise.all(urls.map(async (url) => (await validateUrlWithDns(url))?.reason))
      expect(reasons).toEqual([...Array(13).fill(PRIVATE), INTERNAL, INTERNAL])
    })

    it("should refuse non-HTTP protocols", async () => {
      expect(await validateUrlWithDns("file:///etc/passwd")).toEqual({
        reason: "Unsupported protocol: file:. Only HTTP and HTTPS are allowed.",
        unresolved: false,
      })
    })

    it("should refuse a URL that carries credentials", async () => {
      expect(await validateUrlWithDns("https://user:secret@93.184.216.34/image.png")).toEqual({
        reason: "URLs with credentials are not allowed.",
        unresolved: false,
      })
    })

    it("should refuse a host that resolves to a private address via A records", async () => {
      dnsResolve4Spy.mockResolvedValue(["10.0.0.1"])
      expect(await validateUrlWithDns("https://evil.example.com/redirect")).toEqual({
        reason: "URL resolves to a private or reserved IP address.",
        unresolved: false,
      })
    })

    it("should refuse a host that resolves to a private address via AAAA records", async () => {
      dnsResolve4Spy.mockRejectedValue(new Error("No A records"))
      dnsResolve6Spy.mockResolvedValue(["::1"])
      expect(await validateUrlWithDns("https://evil.example.com/ipv6-only")).toEqual({
        reason: "URL resolves to a private or reserved IP address.",
        unresolved: false,
      })
    })

    it("should fail closed and mark it unresolved when DNS resolution fails", async () => {
      dnsResolve4Spy.mockRejectedValue(new Error("DNS timeout"))
      dnsResolve6Spy.mockRejectedValue(new Error("DNS timeout"))
      expect(await validateUrlWithDns("https://unreachable.example.com")).toEqual({
        reason: "Unable to validate URL - no DNS records found.",
        unresolved: true,
      })
    })

    it("should pass a public host and a bare public address", async () => {
      expect([
        await validateUrlWithDns("https://example.com/page"),
        await validateUrlWithDns("http://93.184.216.34/"),
      ]).toEqual([null, null])
    })
  })

  describe("fetchWithRedirectValidation", () => {
    const options = { signal: new AbortController().signal, accept: "*/*", component: "Test" }

    it("should make no request when the first URL is refused", async () => {
      const requested = routeFetch({})
      const result = await fetchWithRedirectValidation("http://169.254.169.254/latest", options)
      expect({ result, requested }).toEqual({
        result: {
          error: "Access to private or reserved IP addresses is not allowed.",
          refusal: { reason: "Access to private or reserved IP addresses is not allowed.", unresolved: false },
        },
        requested: [],
      })
    })

    it("should not follow a redirect to a private address", async () => {
      const requested = routeFetch({ "https://example.com/redirect": redirect("http://169.254.169.254/metadata") })
      const result = await fetchWithRedirectValidation("https://example.com/redirect", options)
      expect({ error: "error" in result ? result.error : null, requested }).toEqual({
        error: "Redirect blocked: Access to private or reserved IP addresses is not allowed.",
        requested: ["https://example.com/redirect"],
      })
    })

    it("should follow safe redirects", async () => {
      const requested = routeFetch({
        "https://example.com/start": redirect("/final"),
        "https://example.com/final": () => new Response("done"),
      })
      const result = await fetchWithRedirectValidation("https://example.com/start", options)
      expect({ url: "url" in result ? result.url : null, requested }).toEqual({
        url: "https://example.com/final",
        requested: ["https://example.com/start", "https://example.com/final"],
      })
    })

    it("should limit redirect count", async () => {
      routeFetch({ "https://example.com/loop": redirect("https://example.com/loop") })
      const result = await fetchWithRedirectValidation("https://example.com/loop", options)
      expect(result).toEqual({ error: "Too many redirects (max 5)", refusal: null })
    })
  })

  describe("readBytesUpTo", () => {
    it("should return the whole body when it fits the cap", async () => {
      const { bytes, truncated } = await readBytesUpTo(new Response(Buffer.from("12345")), 5)
      expect({ text: bytes.toString(), truncated }).toEqual({ text: "12345", truncated: false })
    })

    it("should cut the body at the cap and say so when there is more", async () => {
      const { bytes, truncated } = await readBytesUpTo(new Response(Buffer.from("123456")), 5)
      expect({ text: bytes.toString(), truncated }).toEqual({ text: "12345", truncated: true })
    })
  })

  describe("createGuardedReader", () => {
    const read = createGuardedReader("Test")
    const limits = { accept: "*/*", maxBytes: 8, timeoutMs: 5000 }

    it("should return the bytes and final URL when the read succeeds", async () => {
      routeFetch({
        "https://example.com/a.png": redirect("https://cdn.example.com/a.png"),
        "https://cdn.example.com/a.png": () => new Response(Buffer.from("image")),
      })
      const result = await read("https://example.com/a.png", limits)
      expect(result.kind === "ok" ? { text: result.bytes.toString(), url: result.url } : result).toEqual({
        text: "image",
        url: "https://cdn.example.com/a.png",
      })
    })

    it("should report a refusal without requesting the address", async () => {
      const requested = routeFetch({})
      expect({ result: await read("http://127.0.0.1/a.png", limits), requested }).toEqual({
        result: { kind: "refused" },
        requested: [],
      })
    })

    it("should report a body past the cap as too large", async () => {
      routeFetch({ "https://example.com/big.png": () => new Response(Buffer.alloc(9)) })
      expect(await read("https://example.com/big.png", limits)).toEqual({ kind: "too_large" })
    })

    it("should report the status when the response is not a success", async () => {
      routeFetch({ "https://example.com/missing.png": () => new Response("no", { status: 404 }) })
      expect(await read("https://example.com/missing.png", limits)).toEqual({ kind: "failed", status: 404 })
    })

    it("should throw when the host does not resolve so the caller can retry", async () => {
      dnsResolve4Spy.mockRejectedValue(new Error("DNS timeout"))
      routeFetch({})
      await expect(read("https://unreachable.example.com/a.png", limits)).rejects.toThrow("no DNS records found")
    })
  })
})
