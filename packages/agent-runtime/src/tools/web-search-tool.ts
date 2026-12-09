import { z } from "zod"
import { AgentStepTypes, AgentToolNames, TOOL_CATEGORIES_BY_NAME } from "@threahq/types"
import { logger } from "../logger"
import { defineAgentTool, type AgentToolResult } from "../runtime/agent-tool"
import { composeAbortSignal } from "../research/research-support"
import { describeWebPageAge, searchWebEngines, type WebPage, type WebSearchEngine } from "./web-search-engines"

const WebSearchSchema = z.object({
  query: z.string().describe("The search query to find information on the web"),
})

export type WebSearchInput = z.infer<typeof WebSearchSchema>

export interface WebSearchResultItem {
  title: string
  url: string
  content: string
  age: string
}

export interface WebSearchResult {
  query: string
  searchedAt?: string
  timezone?: string
  results: WebSearchResultItem[]
  note?: string
}

export interface WebSearchVerdict {
  offTopic: boolean
  ambiguous: boolean
  stale: boolean[]
}

export type WebSearchJudge = (query: string, pages: WebPage[], signal?: AbortSignal) => Promise<WebSearchVerdict | null>

export type WebPageOpener = (url: string, signal: AbortSignal) => Promise<string | null>

export interface CreateWebSearchToolParams {
  engines: WebSearchEngine[]
  maxResults?: number
  currentTime?: string
  timezone?: string
  judge?: WebSearchJudge
  openPage?: WebPageOpener
}

const FETCH_TIMEOUT_MS = 30000
const OPEN_TIMEOUT_MS = 15000
const THIN_OPENED = 3
const OPENED_CHARS = 3000

const OFF_TOPIC_NOTE =
  "None of these results are about what was searched for. Do not answer from them: say the search found nothing on it, or search again with different words."
const CONTRADICTED_AGE =
  ". A current title in these results contradicts the stored text and the page could not be opened, so the text is left out"
const AMBIGUOUS_NOTE =
  "These results are several different things that share a name. Do not pick one: name them briefly and ask which one was meant."

const SENSITIVE_PATTERNS: RegExp[] = [
  /[A-Za-z0-9+/]{40,}={0,2}/g,
  /\b(sk|rk|pk|lf|wos)[-_][A-Za-z0-9_-]{10,}\b/g,
  /\b(stream|user|member|workspace|memo|attachment|session|persona)_[0-9A-HJKMNP-TV-Z]{26}\b/g,
]

function redactQuery(query: string): string {
  let redacted = query
  for (const pattern of SENSITIVE_PATTERNS) {
    redacted = redacted.replace(pattern, "[REDACTED]")
  }
  return redacted
}

export function createWebSearchTool(params: CreateWebSearchToolParams) {
  const { engines, maxResults = 5, currentTime, timezone, judge, openPage } = params
  const recencyHint = currentTime
    ? ` For latest, recent, current, or news queries, take the current date/year from the "## Current Time" section, include it in your query, and judge results against that time.`
    : ""

  const recencyGroundingBullet = currentTime
    ? `- For latest/recent/current/news questions, ground your search and answer against the Current Time section; do not mix stale search results or training-cutoff facts into a "recent" answer`
    : `- For latest/recent/current/news questions, ground recency in web_search tool metadata and fresh results; do not mix stale results or training-cutoff facts into a "recent" answer`

  return defineAgentTool({
    name: "web_search",
    description: `Search the web for current information. Returns relevant results with titles, URLs, and content snippets. Use this when you need up-to-date information or facts not in your training data.${recencyHint}`,
    categories: TOOL_CATEGORIES_BY_NAME[AgentToolNames.WEB_SEARCH],
    promptBlock: `## Web Search

You have a \`web_search\` tool to search the web for current information.

When using web search:
- Search when you need up-to-date information not in your training data
- Search for facts, current events, or specific details you're uncertain about
${recencyGroundingBullet}
- Cite sources in your responses using markdown links: [Title](URL)
- Use the snippets to answer accurately
- Each result's \`age\` says how current its text is. Where a listing's title and older text disagree, the title is current
- A \`note\` on the results says how to treat them; follow it`,
    inputSchema: WebSearchSchema,

    execute: async (input, { signal }): Promise<AgentToolResult> => {
      const sanitizedQuery = redactQuery(input.query)
      const found = await searchOrFailure(engines, input.query, sanitizedQuery, maxResults, signal)
      if (!Array.isArray(found)) return found
      const searchedAt = currentTime ? new Date(currentTime) : new Date()

      const verdict = judge && found.length > 0 ? await judge(sanitizedQuery, found, signal) : null
      if (verdict) {
        logger.debug(
          { query: input.query, offTopic: verdict.offTopic, ambiguous: verdict.ambiguous, stale: verdict.stale },
          "Web search judged"
        )
      }
      const kept = verdict?.offTopic ? [] : found
      const stale = verdict?.stale ?? []
      const pages = openPage
        ? await openPages(openPage, kept, stale, signal)
        : kept.map((page, index) => ({ ...page, contradicted: stale[index] === true }))
      let note: string | undefined
      if (verdict?.offTopic) note = OFF_TOPIC_NOTE
      else if (verdict?.ambiguous) note = AMBIGUOUS_NOTE

      const result: WebSearchResult = {
        query: sanitizedQuery,
        ...(currentTime && { searchedAt: searchedAt.toISOString(), timezone }),
        ...(note && { note }),
        results: pages.map((page) => ({
          title: page.title,
          url: page.url,
          content: page.contradicted ? "" : page.content,
          age: describeWebPageAge(page, searchedAt) + (page.contradicted ? CONTRADICTED_AGE : ""),
        })),
      }

      logger.debug({ query: input.query, resultCount: result.results.length }, "Web search completed")

      const sources = result.results.filter((r) => r.title && r.url).map((r) => ({ title: r.title, url: r.url }))
      return { output: JSON.stringify(result), sources }
    },

    executionPhase: "early",

    trace: {
      stepType: AgentStepTypes.WEB_SEARCH,
      formatContent: (input) => input.query,
      extractSources: (_input, result) =>
        (result.sources ?? []).map((s) => ({ type: "web" as const, title: s.title, url: s.url })),
    },
  })
}

async function searchOrFailure(
  engines: WebSearchEngine[],
  query: string,
  sanitizedQuery: string,
  maxResults: number,
  signal: AbortSignal | undefined
): Promise<WebPage[] | AgentToolResult> {
  const { signal: fetchSignal, cleanup } = composeAbortSignal({
    parent: signal,
    timeoutMs: FETCH_TIMEOUT_MS,
    timeoutReason: "web search timeout",
  })
  try {
    return await searchWebEngines(engines, sanitizedQuery, { maxResults, signal: fetchSignal })
  } catch (error) {
    if (signal?.aborted) {
      logger.info({ query }, "Web search stopped by user")
      return { output: JSON.stringify({ stopped: true, query }) }
    }
    if (
      fetchSignal.aborted ||
      (error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError"))
    ) {
      logger.warn({ query }, "Web search timed out")
      return { output: JSON.stringify({ error: `Search timed out after ${FETCH_TIMEOUT_MS / 1000}s`, query }) }
    }

    logger.error({ error, query }, "Web search failed")
    return {
      output: JSON.stringify({
        error: `Search failed: ${error instanceof Error ? error.message : "Unknown error"}`,
        query,
      }),
    }
  } finally {
    cleanup()
  }
}

type JudgedPage = WebPage & { contradicted: boolean }

async function openPages(
  openPage: WebPageOpener,
  pages: WebPage[],
  stale: boolean[],
  signal: AbortSignal | undefined
): Promise<JudgedPage[]> {
  const thin = new Set(
    pages
      .filter((page) => page.seen === "listed")
      .slice(0, THIN_OPENED)
      .map((page) => page.url)
  )
  const opening = pages.filter((page, index) => stale[index] === true || thin.has(page.url))
  if (opening.length === 0) return pages.map((page, index) => ({ ...page, contradicted: stale[index] === true }))

  const { signal: openSignal, cleanup } = composeAbortSignal({
    parent: signal,
    timeoutMs: OPEN_TIMEOUT_MS,
    timeoutReason: "web search page open timeout",
  })
  try {
    const opened = new Map<string, string>()
    await Promise.all(
      opening.map(async (page) => {
        try {
          const text = await openPage(page.url, openSignal)
          if (text) opened.set(page.url, text.slice(0, OPENED_CHARS))
        } catch (error) {
          logger.debug({ url: page.url, error }, "Web search result could not be opened, keeping the engine's text")
        }
      })
    )
    return pages.map((page, index) => {
      const text = opened.get(page.url)
      return text
        ? { ...page, content: text, seen: "fetched" as const, contradicted: false }
        : { ...page, contradicted: stale[index] === true }
    })
  } finally {
    cleanup()
  }
}
