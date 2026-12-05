import { afterEach, expect, spyOn, test } from "bun:test"
import { run } from "../cli"
import { jsonResponse, TEST_CONFIG } from "../test-support"

const fetchSpy = spyOn(globalThis, "fetch")

afterEach(() => {
  fetchSpy.mockReset()
})

const PAGE = {
  data: [
    { shortcode: ":+1:", type: "native", emoji: "👍", aliases: [":thumbsup:"] },
    { shortcode: ":shipit:", type: "custom", aliases: [], imageUrl: "/api/workspaces/ws_1/emojis/custom/e_1.webp" },
  ],
  hasMore: true,
  cursor: "shipit",
}

test("emoji list maps flags to the wire query and passes the page through as JSON", async () => {
  fetchSpy.mockResolvedValue(jsonResponse(200, PAGE))

  const result = await run(
    ["emoji", "list", "--type", "custom", "--query", "ship", "--after", "a", "--limit", "20", "--json"],
    { config: TEST_CONFIG }
  )

  expect(result.exitCode).toBe(0)
  const url = new URL(String(fetchSpy.mock.calls[0]![0]))
  expect(url.pathname).toBe("/api/v1/workspaces/ws_1/emojis")
  expect(Object.fromEntries(url.searchParams)).toEqual({ type: "custom", query: "ship", after: "a", limit: "20" })
  expect(JSON.parse(result.stdout)).toEqual(PAGE)
})

test("emoji list renders one shortcode per line with the next-page hint", async () => {
  fetchSpy.mockResolvedValue(jsonResponse(200, PAGE))

  const result = await run(["emoji", "list", "-o", "text"], { config: TEST_CONFIG })

  expect(result.exitCode).toBe(0)
  expect(result.stdout.trim().split("\n")).toEqual([":+1:  👍  native", ":shipit:  custom", "… more (--after shipit)"])
})

test("emoji list --most-used asks for the key owner's ranking with the filters but no cursor", async () => {
  const ranked = { data: [PAGE.data[1], PAGE.data[0]] }
  fetchSpy.mockResolvedValue(jsonResponse(200, ranked))

  const result = await run(
    ["emoji", "list", "--most-used", "--type", "all", "--query", "s", "--limit", "5", "-o", "text"],
    { config: TEST_CONFIG }
  )

  expect(result.exitCode).toBe(0)
  const url = new URL(String(fetchSpy.mock.calls[0]![0]))
  expect(url.pathname).toBe("/api/v1/workspaces/ws_1/me/most-used-emojis")
  expect(Object.fromEntries(url.searchParams)).toEqual({ type: "all", query: "s", limit: "5" })
  expect(result.stdout.trim().split("\n")).toEqual([":shipit:  custom", ":+1:  👍  native"])
})

test("emoji list --most-used with --after is refused before any HTTP", async () => {
  const result = await run(["emoji", "list", "--most-used", "--after", "a"], { config: TEST_CONFIG })

  expect(result.exitCode).toBe(1)
  expect((JSON.parse(result.stderr) as { code: string }).code).toBe("INVALID_ARGUMENT")
  expect(fetchSpy).not.toHaveBeenCalled()
})

test("emoji list --most-used surfaces a bot key's USER_KEY_REQUIRED refusal", async () => {
  fetchSpy.mockResolvedValue(jsonResponse(403, { error: "a bot key has none", code: "USER_KEY_REQUIRED" }))

  const result = await run(["emoji", "list", "--most-used"], { config: TEST_CONFIG })

  expect(result.exitCode).toBe(1)
  expect(JSON.parse(result.stderr)).toEqual({ code: "USER_KEY_REQUIRED", message: "a bot key has none" })
})

test("an unknown --type is a usage error (exit 2) before any HTTP", async () => {
  const result = await run(["emoji", "list", "--type", "builtin"], { config: TEST_CONFIG })

  expect(result.exitCode).toBe(2)
  expect((JSON.parse(result.stderr) as { code: string }).code).toBe("USAGE")
  expect(fetchSpy).not.toHaveBeenCalled()
})
