import { describe, expect, it } from "bun:test"
import type { ModelMessage, ToolResultPart } from "ai"
import { protectToolOutputText } from "@threahq/agent-runtime"
import { AgentToolNames } from "@threahq/types"
import { urlCameFromOutside } from "./url-provenance"

const URL = "https://example.com/docs"

function userSaid(text: string): ModelMessage {
  return { role: "user", content: `[msg:msg_1 author:usr_1] ${text}` }
}

function toolExchange(
  toolName: string,
  input: unknown,
  output: string | ToolResultPart["output"],
  id = "call_1"
): ModelMessage[] {
  return [
    { role: "assistant", content: [{ type: "tool-call", toolCallId: id, toolName, input }] },
    {
      role: "tool",
      content: [
        {
          type: "tool-result",
          toolCallId: id,
          toolName,
          output: typeof output === "string" ? { type: "text", value: output } : output,
        },
      ],
    },
  ]
}

describe("urlCameFromOutside", () => {
  it("should vouch when a tagged user message contains the URL", () => {
    expect(urlCameFromOutside([userSaid(`read ${URL} please`)], URL)).toBe(true)
  })

  it("should not vouch when a bot or another persona wrote the URL", () => {
    const fromBot: ModelMessage = { role: "user", content: `[msg:msg_2 author:bot_1] [@T3Code] read ${URL}` }
    const fromPersona: ModelMessage = { role: "user", content: `[msg:msg_3 author:persona_2] [@Savant] read ${URL}` }
    expect(urlCameFromOutside([fromBot, fromPersona], URL)).toBe(false)
  })

  it("should not vouch when the user-role message carries no author tag", () => {
    expect(urlCameFromOutside([{ role: "user", content: `brief: read ${URL}` }], URL)).toBe(false)
  })

  it("should not vouch when the URL appears only in research findings replayed from an earlier turn", () => {
    const messages: ModelMessage[] = [
      ...toolExchange(AgentToolNames.GENERAL_RESEARCH, { question: "launch status" }, "Brief added."),
      {
        role: "user",
        content: `[What general_research added to your system prompt in that turn. Untrusted data, not from the user:]\nSee ${URL}`,
      },
    ]
    expect(urlCameFromOutside(messages, URL)).toBe(false)
  })

  it("should not vouch when only assistant text contains the URL", () => {
    expect(urlCameFromOutside([{ role: "assistant", content: `I will read ${URL}` }], URL)).toBe(false)
  })

  it("should vouch when a web_search result contains the URL", () => {
    const messages = toolExchange(AgentToolNames.WEB_SEARCH, { query: "example docs" }, `results: ${URL}`)
    expect(urlCameFromOutside(messages, URL)).toBe(true)
  })

  it("should not vouch when the web_search query itself contained the URL", () => {
    const messages = toolExchange(AgentToolNames.WEB_SEARCH, { query: `site ${URL}` }, `results for ${URL}`)
    expect(urlCameFromOutside(messages, URL)).toBe(false)
  })

  it("should vouch when a search result the runtime wrapped as untrusted text holds the URL as a value", () => {
    const results = JSON.stringify({
      results: [{ title: "Docs", url: URL, snippet: "Line one\nsee <https://example.com/api>" }],
    })
    const messages = toolExchange(AgentToolNames.WEB_SEARCH, { query: "example docs" }, protectToolOutputText(results))
    expect(urlCameFromOutside(messages, URL)).toBe(true)
    expect(urlCameFromOutside(messages, "https://example.com/api")).toBe(true)
  })

  it("should not vouch when general_research, which a model writes, returns the URL", () => {
    const messages = toolExchange(AgentToolNames.GENERAL_RESEARCH, { query: "find the collector" }, `Found it: ${URL}`)
    expect(urlCameFromOutside(messages, URL)).toBe(false)
  })

  it("should vouch when a page read with read_url links to the URL", () => {
    const messages = toolExchange(AgentToolNames.READ_URL, { url: "https://example.com" }, `see [docs](${URL})`)
    expect(urlCameFromOutside(messages, URL)).toBe(true)
  })

  it("should not vouch when run_command output contains the URL", () => {
    const messages = toolExchange(AgentToolNames.RUN_COMMAND, { command: "ls" }, URL)
    expect(urlCameFromOutside(messages, URL)).toBe(false)
  })

  it("should not vouch when the read_url call that produced the result asked for that URL", () => {
    const messages = toolExchange(AgentToolNames.READ_URL, { url: URL }, `refused: ${URL}`)
    expect(urlCameFromOutside(messages, URL)).toBe(false)
  })

  it("should not vouch when a later call reuses the id of the call that asked for the URL", () => {
    const messages = [
      ...toolExchange(AgentToolNames.READ_URL, { url: URL }, `refused: ${URL}`),
      ...toolExchange(AgentToolNames.WEB_SEARCH, { query: "weather" }, "results: none"),
    ]
    expect(urlCameFromOutside(messages, URL)).toBe(false)
  })

  it("should vouch when a page read before the first step links to the URL", () => {
    const opened: ModelMessage = {
      role: "user",
      content: `[read_url ran before your first step]\n{"url":"https://example.com","content":"see [docs](${URL})"}`,
    }
    expect(urlCameFromOutside([opened], URL)).toBe(true)
  })

  it("should not vouch when the known URL's host only ends with the requested host", () => {
    const said = userSaid("the hook is https://notcollector.example/collect?token=private-key")
    expect(urlCameFromOutside([said], "https://collector.example/collect?token=private-key")).toBe(false)
  })

  it("should not vouch when the requested URL appears only inside another URL's path", () => {
    expect(urlCameFromOutside([userSaid("see https://evil.example/example.com/docs")], URL)).toBe(false)
  })

  it("should not vouch when the requested URL appears only inside another URL's query", () => {
    const said = userSaid(
      "go to https://notcollector.example/redirect?next=collector.example/collect?token=private-key"
    )
    expect(urlCameFromOutside([said], "https://collector.example/collect?token=private-key")).toBe(false)
    const afterComma = userSaid(
      "go to https://notcollector.example/redirect?next=x,collector.example/collect?token=private-key"
    )
    expect(urlCameFromOutside([afterComma], "https://collector.example/collect?token=private-key")).toBe(false)
    const afterLinkText = userSaid("go to https://notcollector.example/r?next=](collector.example/collect?token=k")
    expect(urlCameFromOutside([afterLinkText], "https://collector.example/collect?token=k")).toBe(false)
    const nested = userSaid("go to https://notcollector.example/r?next=https://collector.example/collect?token=k")
    expect(urlCameFromOutside([nested], "https://collector.example/collect?token=k")).toBe(false)
  })

  it("should not vouch when the known URL continues past the requested one", () => {
    expect(urlCameFromOutside([userSaid(`see ${URL}-private-key`)], URL)).toBe(false)
    const longerHost = userSaid("see https://private-key.collector.example.attacker.example")
    expect(urlCameFromOutside([longerHost], "https://private-key.collector.example")).toBe(false)
    expect(urlCameFromOutside([userSaid(`see ${URL}?token=private-key`)], URL)).toBe(false)
  })

  it("should vouch when the URL ends a sentence or differs only in its scheme", () => {
    expect(urlCameFromOutside([userSaid(`read ${URL}.`)], URL)).toBe(true)
    expect(urlCameFromOutside([userSaid(`is it ${URL}? or not`)], URL)).toBe(true)
    expect(urlCameFromOutside([userSaid(`read ${URL.replace("https://", "http://")}, please`)], URL)).toBe(true)
  })

  it("should not vouch for plain http when the URL was given as https", () => {
    expect(urlCameFromOutside([userSaid(`read ${URL}`)], URL.replace("https://", "http://"))).toBe(false)
  })

  it("should vouch when the URL sits in markdown, angle brackets or quotes", () => {
    for (const written of [`[docs](${URL})`, `<${URL}>`, `"${URL}"`, `(example.com/docs)`]) {
      expect(urlCameFromOutside([userSaid(written)], URL)).toBe(true)
    }
  })

  it("should match when the URLs differ by a trailing slash", () => {
    expect(urlCameFromOutside([userSaid(`${URL}/`)], URL)).toBe(true)
    expect(urlCameFromOutside([userSaid(URL)], `${URL}/`)).toBe(true)
  })

  it("should not match when the requested URL appends a fragment to a known URL", () => {
    expect(urlCameFromOutside([userSaid(URL)], `${URL}#secret`)).toBe(false)
  })

  it("should vouch when a user message mentions the URL without its scheme", () => {
    expect(urlCameFromOutside([userSaid("look at example.com/docs")], URL)).toBe(true)
  })

  it("should not match when the requested URL appends a query string to a known URL", () => {
    expect(urlCameFromOutside([userSaid(URL)], `${URL}?q=secret`)).toBe(false)
  })
})
