import { exportJWK, generateKeyPair, SignJWT } from "jose"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import { onRequest as publicRoute } from "../functions/service-status.json"
import { onRequest as operatorRoute } from "../functions/ops/service-notice"
import {
  isStrongETag,
  parseServiceNotice,
  parseServiceNoticeUpdate,
  SERVICE_NOTICE_VERSION_HEADER,
} from "../service-notice/contract"

const operator = "https://app.threa.io/ops/service-notice"
const access = {
  NOTICE_ACCESS_ISSUER: "https://notice-test.cloudflareaccess.com",
  NOTICE_ACCESS_AUD: "service-notice-test",
}
const publicRequest = new Request("https://app.threa.io/service-status.json")
const keys = await generateKeyPair("RS256", { extractable: true })
const signer = new SignJWT({})
  .setProtectedHeader({ alg: "RS256", kid: "notice-test" })
  .setIssuer(access.NOTICE_ACCESS_ISSUER)
  .setAudience(access.NOTICE_ACCESS_AUD)
const assertion = await signer.setExpirationTime("1h").sign(keys.privateKey)
const publicKey = { ...(await exportJWK(keys.publicKey)), alg: "RS256", kid: "notice-test" }

beforeAll(() => {
  vi.stubGlobal("fetch", async (url: string) => {
    expect(url).toBe(access.NOTICE_ACCESS_ISSUER + "/cdn-cgi/access/certs")
    return Response.json({ keys: [publicKey] })
  })
})

afterAll(() => {
  vi.unstubAllGlobals()
})

function createStorage(initial: unknown) {
  let body = initial
  let seq = 0
  const get = vi.fn(async () => {
    const snapshot = body
    return { json: async () => snapshot, httpEtag: `"v${seq}"` }
  })
  const put = vi.fn(async (_key: string, value: string, options: { onlyIf: { etagMatches: string } }) => {
    if (options.onlyIf.etagMatches !== `v${seq}`) return null
    seq++
    body = JSON.parse(value)
    return { httpEtag: `"v${seq}"` }
  })
  const binding = { get, put } as unknown as NonNullable<Parameters<typeof publicRoute>[0]["env"]["SERVICE_NOTICES"]>
  return { env: { ...access, SERVICE_NOTICES: binding }, get, put }
}

function update(message: unknown, headers: HeadersInit = {}, region?: unknown): Request {
  return new Request(operator, {
    method: "PUT",
    headers: {
      "CF-Access-Jwt-Assertion": assertion,
      "Content-Type": "application/json",
      ...headers,
    },
    body: JSON.stringify({ message, region }),
  })
}

describe("service notice contract", () => {
  it("normalizes whitespace and accepts null and 180 UTF-16 units", () => {
    expect(parseServiceNoticeUpdate({ message: "  An outage  " })).toEqual({ message: "An outage" })
    expect(parseServiceNotice({ message: "  An outage  " })).toBeUndefined()
    expect(parseServiceNotice({ message: null })).toEqual({ message: null })
    expect(parseServiceNotice({ message: "🙂".repeat(90) })).toBeDefined()
  })

  it.each(["", "  ", "\ntext", "a\u2028b", "🙂".repeat(91), 12, []])("rejects invalid text %s", (message) => {
    expect(parseServiceNotice({ message })).toBeUndefined()
  })

  it.each([{ local: "Outage" }, { "eu-north-1": null }, { "eu-north-1": " Outage" }, null, []])(
    "rejects an invalid public regions map %s",
    (regions) => {
      expect(parseServiceNotice({ message: null, regions })).toBeUndefined()
    }
  )

  it.each(["*", '"*"', 'W/"v1"', '"v1","v2"', "v1"])("rejects invalid version %s", (version) => {
    expect(isStrongETag(version)).toBe(false)
  })
})

describe("Pages public endpoint", () => {
  it("serves a seeded JSON object and hides private metadata", async () => {
    for (const body of [{ message: "Outage" }, { message: "Outage", version: "private-version" }]) {
      const { env, get } = createStorage(body)
      const result = await publicRoute({ request: publicRequest, env })
      expect(get).toHaveBeenCalledWith("service-status.json")
      expect(result.headers.get("Cache-Control")).toBe("no-store")
      expect(result.headers.get(SERVICE_NOTICE_VERSION_HEADER)).toBe('"v0"')
      expect(await result.json()).toEqual({ message: "Outage" })
    }
  })

  it("returns 503 for invalid, missing, unbound, and failing storage", async () => {
    const { env, get } = createStorage({ message: 123 })
    const requests = [{}, env]
    for (const storage of requests)
      expect((await publicRoute({ request: publicRequest, env: storage })).status).toBe(503)
    get.mockImplementationOnce(async () => {
      throw new Error("storage failure")
    })
    expect((await publicRoute({ request: publicRequest, env })).status).toBe(503)
  })
})

describe("Pages operator endpoint", () => {
  it("serves the standalone page with a valid assertion", async () => {
    const request = new Request(operator + "?login=done", { headers: { "CF-Access-Jwt-Assertion": assertion } })
    const result = await operatorRoute({ request, env: access })
    expect(result.status).toBe(200)
    expect(result.headers.get("Cache-Control")).toBe("no-store")
    expect(result.headers.get("Content-Security-Policy")).toContain("frame-ancestors 'none'")
    expect(await result.text()).toContain("Threa service notice")
  })

  it("rejects missing, invalid, expired, wrong-audience, wrong-issuer and wrong-signature assertions", async () => {
    const foreign = await generateKeyPair("RS256")
    const wrongSignature = await signer.sign(foreign.privateKey)
    const wrongAudience = await signer.setAudience("wrong").sign(keys.privateKey)
    const wrongIssuer = await signer
      .setAudience(access.NOTICE_ACCESS_AUD)
      .setIssuer("https://example.com")
      .sign(keys.privateKey)
    const expired = await signer.setIssuer(access.NOTICE_ACCESS_ISSUER).setExpirationTime("0s").sign(keys.privateKey)
    const noExpiry = await new SignJWT({ aud: access.NOTICE_ACCESS_AUD, iss: access.NOTICE_ACCESS_ISSUER })
      .setProtectedHeader({ alg: "RS256", kid: "notice-test" })
      .sign(keys.privateKey)

    for (const value of ["", "invalid", wrongSignature, wrongAudience, wrongIssuer, expired, noExpiry]) {
      const { env, put } = createStorage({ message: null })
      const headers = { "CF-Access-Jwt-Assertion": value, "If-Match": '"v0"' }
      const read = new Request(operator, { headers })
      expect((await operatorRoute({ request: read, env })).status).toBe(403)
      expect((await operatorRoute({ request: update("Outage", headers), env })).status).toBe(403)
      expect(put).not.toHaveBeenCalled()
    }
  })

  it("rejects foreign URL, foreign origin, malformed preconditions and invalid JSON shape without a write", async () => {
    const { env, put } = createStorage({ message: null })
    for (const [request, status] of [
      [new Request(operator.replace("app.threa.io", "preview.pages.dev")), 404],
      [update("Outage", { Origin: "https://example.com" }), 403],
      [update("Outage"), 428],
      [update("Outage", { "If-Match": "*" }), 400],
      [update("Outage", { "If-Match": '"v0"', "Content-Type": "text/plain" }), 415],
      [update("Outage\nSecond line", { "If-Match": '"v0"' }), 400],
    ] as const) {
      expect((await operatorRoute({ request, env })).status).toBe(status)
    }
    expect(put).not.toHaveBeenCalled()
  })

  it("keeps all regional notices across a global publish and clear", async () => {
    const { env } = createStorage({ message: null })
    let version = '"v0"'
    const write = async (message: string | null, region?: string) => {
      const response = await operatorRoute({ request: update(message, { "If-Match": version }, region), env })
      expect(response.status).toBe(200)
      version = response.headers.get(SERVICE_NOTICE_VERSION_HEADER)!
      return response.json()
    }

    expect(await write(" Stockholm outage ", "eu-north-1")).toEqual({
      message: null,
      regions: { "eu-north-1": "Stockholm outage" },
    })
    const regions = { "eu-north-1": "Stockholm outage", "us-east-1": "Virginia outage" }
    expect(await write("Virginia outage", "us-east-1")).toEqual({ message: null, regions })
    const staleClear = update(null, { "If-Match": version }, "eu-north-1")
    expect(await write("Global outage")).toEqual({ message: "Global outage", regions })
    expect(await write(null)).toEqual({ message: null, regions })
    expect((await operatorRoute({ request: staleClear, env })).status).toBe(412)
    expect(await (await publicRoute({ request: publicRequest, env })).json()).toEqual({ message: null, regions })
    expect(await write(null, "eu-north-1")).toEqual({
      message: null,
      regions: { "us-east-1": "Virginia outage" },
    })
    expect(await write(null, "us-east-1")).toEqual({ message: null })
  })

  it("allows only one write when two regions are edited concurrently", async () => {
    const { env, get, put } = createStorage({ message: null })
    const read = get.getMockImplementation()!
    const bothRead = Promise.withResolvers<void>()
    get.mockImplementation(async () => {
      const result = await read()
      if (get.mock.calls.length === 2) bothRead.resolve()
      await bothRead.promise
      return result
    })
    const write = (region: string) => operatorRoute({ request: update("Outage", { "If-Match": '"v0"' }, region), env })
    const results = await Promise.all([write("eu-north-1"), write("us-east-1")])
    expect(results.map(({ status }) => status).sort()).toEqual([200, 412])
    expect(put).toHaveBeenCalledTimes(2)
  })

  it.each(["local", "unknown", null, "", [], "toString"])(
    "rejects an invalid region %s before writing",
    async (region) => {
      const { env, put } = createStorage({ message: "Global outage" })
      expect((await operatorRoute({ request: update(null, { "If-Match": '"v0"' }, region), env })).status).toBe(400)
      expect(put).not.toHaveBeenCalled()
    }
  )

  it("conditionally publishes, rejects stale changes and clears with a fresh private version", async () => {
    const { env, put } = createStorage({ message: null })
    const published = await operatorRoute({
      request: update("  Outage  ", { Origin: "https://app.threa.io", "If-Match": '"v0"' }),
      env,
    })
    expect(published.status).toBe(200)
    expect(published.headers.get(SERVICE_NOTICE_VERSION_HEADER)).toBe('"v1"')
    expect(await published.json()).toEqual({ message: "Outage" })
    expect(put).toHaveBeenNthCalledWith(1, "service-status.json", expect.any(String), {
      onlyIf: { etagMatches: "v0" },
    })

    expect((await operatorRoute({ request: update(null, { "If-Match": '"v0"' }), env })).status).toBe(412)
    expect(await (await publicRoute({ request: publicRequest, env })).json()).toEqual({ message: "Outage" })

    const cleared = await operatorRoute({ request: update(null, { "If-Match": '"v1"' }), env })
    expect(cleared.status).toBe(200)
    expect(cleared.headers.get(SERVICE_NOTICE_VERSION_HEADER)).toBe('"v2"')
    expect(await cleared.json()).toEqual({ message: null })
    expect(await (await publicRoute({ request: publicRequest, env })).json()).toEqual({ message: null })
    expect(JSON.parse(put.mock.calls[0][1]).version).not.toBe(JSON.parse(put.mock.calls[1][1]).version)
  })
})
