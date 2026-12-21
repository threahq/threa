import { z } from "zod"
import { AgentStepTypes, AgentToolNames, TOOL_CATEGORIES_BY_NAME } from "@threahq/types"
import { defineAgentTool, type AgentToolResult } from "../runtime/agent-tool"
import { GENERAL_RESEARCH_TOTAL_BUDGET_MS } from "./config"
import type { GeneralResearchResult } from "./general-researcher"

const GeneralResearchSchema = z.object({
  query: z
    .string()
    .describe(
      "The question to research. State it fully and self-contained — the researcher does not see the chat, only this query."
    ),
})

export type GeneralResearchToolInput = z.infer<typeof GeneralResearchSchema>

export interface RunGeneralResearchOptions {
  signal: AbortSignal
  onSubstep: (text: string) => void
  deadlineAt: number
}

export type GeneralResearchScope = "workspace-web-integrations" | "web-only"

export interface GeneralResearchCallbacks {
  runGeneralResearch: (query: string, opts: RunGeneralResearchOptions) => Promise<GeneralResearchResult>
  scope: GeneralResearchScope
}

const BRIEF_HEADING = "## Research Brief"

const RESEARCH_PROSE_BY_SCOPE: Record<GeneralResearchScope, { description: string; promptBlock: string }> = {
  "workspace-web-integrations": {
    description:
      'Your default tool for any research, news, or current-events question — reach for it whenever the user wants current information, an overview of a topic, recent developments, or anything you would otherwise answer by running web searches yourself. There is no complexity threshold: a single broad question like "what\'s new in AI" qualifies just as much as a multi-source one. It runs bounded (~2 minute) research across the public web, workspace knowledge, and connected integrations (GitHub, Linear) in one pass and returns a synthesised, cited brief. Only reach for a single direct tool instead when it clearly suffices: web_search or read_url for a quick one-fact lookup, workspace_research for workspace-only recall, or a specific GitHub/Linear tool.',
    promptBlock: `## General Research

You have a \`general_research\` tool — your default for any research, news, or current-events question. It runs bounded (~2 minute) research across the public web, workspace memory, and connected integrations (GitHub, Linear) in one pass and returns a synthesised, cited brief.

${sharedResearchGuidance(
  "Reach for a simpler tool only when it plainly suffices — `workspace_research` for workspace-only recall, `web_search`/`read_url` for a single quick fact, or a specific GitHub/Linear tool."
)}`,
  },
  "web-only": {
    description:
      'Your default tool for any research, news, or current-events question — reach for it whenever the user wants current information, an overview of a topic, recent developments, or anything you would otherwise answer by running web searches yourself. There is no complexity threshold: a single broad question like "what\'s new in AI" qualifies just as much as a multi-source one. It runs bounded (~2 minute) research across the public web in one pass and returns a synthesised, cited brief. Only reach for web_search or read_url instead when a quick one-fact lookup clearly suffices.',
    promptBlock: `## General Research

You have a \`general_research\` tool — your default for any research, news, or current-events question. It runs bounded (~2 minute) research across the public web in one pass and returns a synthesised, cited brief.

${sharedResearchGuidance(
  "Reach for a simpler tool only when it plainly suffices — `web_search`/`read_url` for a single quick fact."
)}`,
  },
}

function sharedResearchGuidance(simplerToolSentence: string): string {
  return `Reach for general_research whenever the user:
- Asks about news, recent developments, or "what's happening with X"
- Wants an overview of a topic, a comparison, or the current state of something
- Asks anything you would otherwise answer by running one or more web searches yourself

Do not judge whether the question is "complex enough" or "spans multiple sources" — there is no such threshold. A broad, open-ended prompt (an invitation to explore a topic, catch up on a field, or summarise what's been happening) is exactly what this tool is for, just as much as a precise multi-source one. When a question is research- or news-flavoured and you are choosing between this and searching by hand, use general_research: it searches more thoroughly and comes back with cited sources.

${simplerToolSentence} Do not reach for general_research for greetings, small talk, or questions you can already answer from your own knowledge.

Pass a fully self-contained \`query\`: the researcher does not see this conversation, only the query you give it. The brief comes back as a message right after the tool result, under \`${BRIEF_HEADING}\`. The tool result carries only status. Read the brief and answer the user directly from it, in your own voice, keeping its cited sources. Never tell the user the brief was "attached" or otherwise narrate the plumbing; just give them the answer. The brief may come back \`partial: true\` if the user stopped it or it ran out of time — answer with what it found and note that the view may be incomplete.`
}

const NEVER_SIGNAL = new AbortController().signal

export function createGeneralResearchTool(callbacks: GeneralResearchCallbacks) {
  const { runGeneralResearch, scope } = callbacks
  const prose = RESEARCH_PROSE_BY_SCOPE[scope]

  return defineAgentTool({
    name: "general_research",
    description: prose.description,
    categories: TOOL_CATEGORIES_BY_NAME[AgentToolNames.GENERAL_RESEARCH],
    promptBlock: prose.promptBlock,
    inputSchema: GeneralResearchSchema,

    execute: async (input, { signal, onProgress }): Promise<AgentToolResult> => {
      const deadlineAt = Date.now() + GENERAL_RESEARCH_TOTAL_BUDGET_MS
      const result = await runGeneralResearch(input.query, {
        signal: signal ?? NEVER_SIGNAL,
        onSubstep: (text) => onProgress?.(text),
        deadlineAt,
      })

      const partial = result.partial === true
      const brief = result.brief.trim()
      const sourceItems = result.sources.filter((s) => s.title && s.url)

      const output = JSON.stringify({
        status: partial ? "partial" : "ok",
        partial,
        partialReason: partial ? (result.partialReason ?? null) : null,
        briefAdded: Boolean(brief),
        briefLocation: brief ? "the message after this tool result, under the Research Brief heading" : null,
        sourceCount: sourceItems.length,
        substeps: result.substeps,
      })

      return {
        output,
        provenanceStreamIds: result.provenanceStreamIds,
        sources: sourceItems,
        findings: brief ? `${BRIEF_HEADING}\n\n${brief}` : undefined,
      }
    },

    trace: {
      stepType: AgentStepTypes.RESEARCH,
      formatContent: (_input, result) => {
        try {
          const summary = JSON.parse(result.output) as Record<string, unknown>
          const brief = result.findings?.slice(BRIEF_HEADING.length).trim()
          return JSON.stringify(brief ? { ...summary, brief } : summary)
        } catch {
          return result.output
        }
      },
      extractSources: (_input, result) =>
        (result.sources ?? []).map((source) => ({
          type: source.type ?? "web",
          title: source.title,
          url: source.url,
          snippet: source.snippet,
        })),
    },
  })
}
