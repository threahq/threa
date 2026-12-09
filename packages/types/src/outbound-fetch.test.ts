import { describe, expect, test } from "bun:test"
import { isRedditUrl, REDDIT_CRAWLER_USER_AGENT, resolveFetchUserAgent, threaFetchUserAgent } from "./outbound-fetch"

describe("isRedditUrl", () => {
  test("does not match lookalike or unrelated hosts", () => {
    expect(isRedditUrl("https://notreddit.com/r/ClaudeAI")).toBe(false)
    expect(isRedditUrl("https://reddit.com.evil.example/r/x")).toBe(false)
    expect(isRedditUrl("https://example.com")).toBe(false)
    expect(isRedditUrl("not a url")).toBe(false)
  })
})

describe("resolveFetchUserAgent", () => {
  test("routes Reddit hosts through the recognized crawler token", () => {
    expect(resolveFetchUserAgent("Link Preview", "https://www.reddit.com/r/ClaudeAI/comments/abc/")).toBe(
      REDDIT_CRAWLER_USER_AGENT
    )
    expect(resolveFetchUserAgent("Agent Reader", "https://redd.it/abc123")).toBe(REDDIT_CRAWLER_USER_AGENT)
  })

  test("should carry the +contact URL when building the polite user agent and the facebookexternalhit token for Reddit", () => {
    expect([
      resolveFetchUserAgent("Link Preview", "https://www.amazon.com/dp/B000"),
      resolveFetchUserAgent("Link Preview", "https://www.reddit.com/r/ClaudeAI/"),
    ]).toEqual(["Threa/1.0 (Link Preview; +https://threa.io/bot)", "facebookexternalhit/1.1"])
  })

  test("uses the polite component-tagged UA for everything else", () => {
    expect(resolveFetchUserAgent("Agent Reader", "https://example.com/post")).toBe(threaFetchUserAgent("Agent Reader"))
  })
})
