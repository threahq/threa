import { AgentSessionStatuses } from "@threahq/types"
import type { Pool } from "pg"
import type { ModelMessage, ToolResultPart } from "ai"
import { messageChars, type AI, type ConfigResolver } from "@threahq/agent-runtime"
import { COMPONENT_PATHS, type SessionCompactionConfig } from "../../lib/ai/config-resolver"
import { AgentSessionRepository } from "./session-repository"
import { summaryTurn, withoutDeletedMessages } from "./companion/conversation-replay"
import { isTurnContextMessage } from "./companion/turn-context"
import { logger } from "../../lib/logger"

const VERBATIM_SHARE = 0.4
const SUMMARY_INPUT_PART_CHARS = 20_000

export interface CompactionSummaryRequest {
  workspaceId: string
  sessionId: string
  previousSummary: string | null
  messages: ModelMessage[]
}

export interface CompactionSummarizer {
  summarize(request: CompactionSummaryRequest): Promise<string>
}

export function selectCompactionCut(params: {
  summaryChars: number
  sessionChars: number[]
  budgetChars: number
}): number {
  const { summaryChars, sessionChars, budgetChars } = params
  const total = sessionChars.reduce((sum, chars) => sum + chars, summaryChars)
  if (total <= budgetChars || sessionChars.length < 2) return 0
  const verbatimChars = budgetChars * VERBATIM_SHARE
  let firstKept = sessionChars.length - 1
  let keptChars = sessionChars[firstKept]!
  while (firstKept > 0 && keptChars + sessionChars[firstKept - 1]! <= verbatimChars) {
    firstKept -= 1
    keptChars += sessionChars[firstKept]!
  }
  return firstKept
}

export interface SessionCompactionServiceDeps {
  pool: Pool
  summarizer: CompactionSummarizer
  budgetChars: number
}

export class SessionCompactionService {
  constructor(private readonly deps: SessionCompactionServiceDeps) {}

  async compact(params: { workspaceId: string; sessionId: string }): Promise<{ written: boolean }> {
    const { workspaceId, sessionId } = params
    const { pool, summarizer, budgetChars } = this.deps

    const session = await AgentSessionRepository.findById(pool, workspaceId, sessionId)
    if (!session || session.status !== AgentSessionStatuses.COMPLETED) return { written: false }

    const stored = await AgentSessionRepository.loadConversation(pool, workspaceId, {
      streamId: session.streamId,
      personaId: session.personaId,
    })
    const { compaction } = stored
    const sessions = stored.sessions.flatMap((s) => (s.transcript ? [{ ...s, transcript: s.transcript }] : []))
    const compactCount = selectCompactionCut({
      summaryChars: compaction ? messageChars(summaryTurn(compaction.summary)) : 0,
      sessionChars: sessions.map((s) => s.transcript.messages.reduce((sum, m) => sum + messageChars(m), 0)),
      budgetChars,
    })
    if (compactCount === 0) return { written: false }

    const compacting = sessions.slice(0, compactCount)
    const carrier = sessions.at(-1)!
    const summary = await summarizer.summarize({
      workspaceId,
      sessionId: carrier.id,
      previousSummary: compaction?.summary ?? null,
      messages: await withoutDeletedMessages(
        pool,
        workspaceId,
        compacting.flatMap((s) => s.transcript.messages)
      ),
    })

    const sources = [...(compaction ? [compaction] : []), ...compacting.map((s) => s.transcript)]
    const written = await AgentSessionRepository.setCompaction(pool, workspaceId, carrier.id, {
      summary,
      throughSessionId: compacting.at(-1)!.id,
      throughCompletedAt: compacting.at(-1)!.completedAt,
      sourceStreamIds: [...new Set(sources.flatMap((s) => s.sourceStreamIds))],
      audienceBrowses: sources.some((s) => s.audienceBrowses),
    })
    logger.info(
      { workspaceId, sessionId, carrierSessionId: carrier.id, compactedSessions: compactCount, written },
      "Session compaction processed"
    )
    return { written }
  }
}

function clip(text: string): string {
  return text.length > SUMMARY_INPUT_PART_CHARS ? `${text.slice(0, SUMMARY_INPUT_PART_CHARS)} [...]` : text
}

function renderToolOutput(output: ToolResultPart["output"]): string {
  switch (output.type) {
    case "text":
    case "error-text":
      return output.value
    case "json":
    case "error-json":
      return JSON.stringify(output.value)
    case "content":
      return output.value.map((part) => (part.type === "text" ? part.text : `[${part.type}]`)).join("\n")
    case "execution-denied":
      return "[execution denied]"
  }
}

function renderMessage(message: ModelMessage): string[] {
  switch (message.role) {
    case "system":
      return []
    case "user": {
      if (isTurnContextMessage(message)) return []
      const text =
        typeof message.content === "string"
          ? message.content
          : message.content.map((part) => (part.type === "text" ? part.text : `[${part.type}]`)).join("\n")
      return [`[conversation]\n${clip(text)}`]
    }
    case "assistant": {
      if (typeof message.content === "string") return [`[me]\n${clip(message.content)}`]
      return message.content.flatMap((part) => {
        if (part.type === "text") return [`[me]\n${clip(part.text)}`]
        if (part.type === "tool-call") return [`[I called ${part.toolName}]\n${clip(JSON.stringify(part.input))}`]
        return []
      })
    }
    case "tool":
      return message.content.flatMap((part) =>
        part.type === "tool-result" ? [`[${part.toolName} returned]\n${clip(renderToolOutput(part.output))}`] : []
      )
  }
}

function renderCompactionInput(request: Pick<CompactionSummaryRequest, "previousSummary" | "messages">): string {
  const previous = request.previousSummary ?? "None: this is the first summary of this conversation."
  const turns = request.messages.flatMap(renderMessage).join("\n\n")
  return `Previous summary:\n${previous}\n\nTurns being replaced:\n\n${turns}`
}

export class ModelCompactionSummarizer implements CompactionSummarizer {
  constructor(private readonly deps: { ai: AI; configResolver: ConfigResolver }) {}

  async summarize(request: CompactionSummaryRequest): Promise<string> {
    const { workspaceId, sessionId } = request
    const config = await this.deps.configResolver.resolve<SessionCompactionConfig>(
      COMPONENT_PATHS.COMPANION_SESSION_COMPACTION
    )
    const { value } = await this.deps.ai.generateText({
      model: config.modelId,
      temperature: config.temperature,
      maxTokens: config.maxTokens,
      telemetry: {
        functionId: "agent.session-compaction",
        metadata: { workspace_id: workspaceId, session_id: sessionId, compacted_messages: request.messages.length },
      },
      context: { workspaceId, sessionId, origin: "system" },
      messages: [
        { role: "system", content: config.systemPrompt },
        { role: "user", content: renderCompactionInput(request) },
      ],
    })
    const summary = value.trim()
    if (!summary) throw new Error(`Session compaction for ${sessionId} returned an empty summary`)
    return summary
  }
}
