import { z } from "zod"
import { AgentStepTypes, ToolPrivacyCategories } from "@threahq/types"
import type { WorkspaceAgentResult } from "../researcher"
import { WORKSPACE_AGENT_TOTAL_BUDGET_MS } from "../researcher/config"
import { defineAgentTool, type AgentToolResult } from "../runtime"

export const WORKSPACE_RESEARCH_TOOL_NAME = "workspace_research"

const WorkspaceResearchSchema = z.object({
  query: z.string().describe("What information you need from the workspace"),
})

export interface RunWorkspaceAgentOptions {
  signal: AbortSignal
  onSubstep: (text: string) => void
  deadlineAt: number
}

export interface WorkspaceResearchCallbacks {
  runWorkspaceAgent: (query: string, opts: RunWorkspaceAgentOptions) => Promise<WorkspaceAgentResult>
}

const NEVER_SIGNAL = new AbortController().signal

export function createWorkspaceResearchTool(callbacks: WorkspaceResearchCallbacks) {
  const { runWorkspaceAgent } = callbacks

  return defineAgentTool({
    name: WORKSPACE_RESEARCH_TOOL_NAME,
    description:
      "Retrieve relevant workspace memory (messages, memos, attachments) for the current conversation when you need additional context.",
    categories: [ToolPrivacyCategories.WORKSPACE],
    promptBlock: `## Workspace Research

You have a \`workspace_research\` tool to retrieve relevant workspace memory (past messages, memos, and shared attachments).

Use workspace_research when:
- The user references past decisions, conversations, or people in this workspace
- The user asks about a specific project, document, or file they've shared
- Answering correctly requires information that lives in workspace history (not general knowledge)
- The user describes what they want by direction rather than detail — pass their description in their own words, with any names, places or time hints they gave, instead of reducing it to keywords

Do NOT use workspace_research for:
- Greetings, small talk, or acknowledgments (e.g. "hi", "thanks", "pie")
- General knowledge questions you can answer directly
- Simple clarification or rephrasing requests
- Questions where you clearly already have enough context

What it finds comes back as a message right after the tool result, under \`## Retrieved Knowledge\`. The tool result carries only counts. \`partial: true\` means the search was cut short: answer from what was found and say your view may be incomplete.`,
    inputSchema: WorkspaceResearchSchema,

    execute: async (input, { signal, onProgress }): Promise<AgentToolResult> => {
      const deadlineAt = Date.now() + WORKSPACE_AGENT_TOTAL_BUDGET_MS
      const result = await runWorkspaceAgent(input.query, {
        signal: signal ?? NEVER_SIGNAL,
        onSubstep: (text) => onProgress?.(text),
        deadlineAt,
      })

      const partial = result.partial === true
      const attachmentCount = result.attachments?.length ?? 0
      const found = result.memos.length + result.messages.length + attachmentCount > 0

      const sourceItems = result.sources
        .filter((s) => s.title && s.url)
        .map((s) => ({
          ...s,
          title: s.title,
          url: s.url,
          type: s.type,
          snippet: s.snippet,
        }))

      const output = JSON.stringify({
        status: partial ? "partial" : "ok",
        partial,
        partialReason: partial ? (result.partialReason ?? null) : null,
        contextAdded: Boolean(result.retrievedContext?.trim()),
        findings: found ? "in the message after this tool result, under the Retrieved Knowledge heading" : null,
        sourceCount: sourceItems.length,
        memoCount: result.memos.length,
        messageCount: result.messages.length,
        attachmentCount,
        substeps: result.substeps,
      })

      const provenanceStreamIds = [
        ...result.memos.flatMap((m) => m.memo.sourceStreamIds ?? (m.sourceStream ? [m.sourceStream.id] : [])),
        ...result.messages.flatMap((m) => [m.streamId, ...(m.quoteStreamIds ?? [])]),
        ...(result.attachments ?? []).flatMap((a) => (a.streamId ? [a.streamId] : [])),
      ]

      return {
        output,
        provenanceStreamIds,
        sources: sourceItems,
        findings: result.retrievedContext?.trim() || undefined,
      }
    },

    trace: {
      stepType: AgentStepTypes.WORKSPACE_SEARCH,
      formatContent: (_input, result) => {
        try {
          return result.output
        } catch {
          return "{}"
        }
      },
      extractSources: (_input, result) =>
        (result.sources ?? []).map((source) => {
          const s = source as WorkspaceAgentResult["sources"][number]

          return {
            type: s.traceType ?? (s.type === "web" ? "web" : "workspace"),
            title: s.title,
            url: s.url,
            snippet: s.snippet,
            memoId: s.memoId,
            streamId: s.streamId,
            streamName: s.streamName,
            messageId: s.messageId,
            authorName: s.authorName,
            authoredByKind: s.authoredByKind,
          }
        }),
    },
  })
}
