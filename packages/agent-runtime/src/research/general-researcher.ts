import type { LanguageModel } from "ai"
import type { SourceItem } from "@threahq/types"
import type { CostContext } from "../ai/ai"
import { AgentRuntime, mergeSourceItems } from "../runtime/agent-runtime"
import type { AgentRuntimeAI } from "../runtime/agent-runtime"
import type { AgentTool } from "../runtime/agent-tool"
import type { ToolGuardian } from "../runtime/tool-guardian"
import { TurnDigestCollector } from "../runtime/turn-digest"
import { logger } from "../logger"
import { composeAbortSignal } from "./research-support"
import { ResearchProgressObserver } from "./progress-observer"
import {
  GENERAL_RESEARCH_MAX_BRIEF_CHARS,
  GENERAL_RESEARCH_MAX_ITERATIONS,
  GENERAL_RESEARCH_SYSTEM_PROMPT,
  GENERAL_RESEARCH_TEMPERATURE,
} from "./config"

const MAX_RESULT_SOURCES = 30

export interface GeneralResearchSubstep {
  text: string
  at: string
}

export interface GeneralResearchResult {
  brief: string
  sources: SourceItem[]
  substeps: GeneralResearchSubstep[]
  provenanceStreamIds: string[]
  partial?: boolean
  partialReason?: "user_abort" | "timeout" | "max_iterations"
}

export interface RunGeneralResearchDeps {
  ai: AgentRuntimeAI
  model: LanguageModel
  modelString: string
  telemetry: { functionId: string; metadata?: Record<string, string | number | boolean> }
  temperature?: number
  maxIterations?: number
  toolGuardian?: ToolGuardian
}

export interface GeneralResearchRunInput {
  workspaceId?: string
  query: string
  conversationContext?: string
  tools: AgentTool[]
  costContext: CostContext
  signal: AbortSignal
  deadlineAt: number
  onSubstep: (text: string) => void
}

export async function runGeneralResearch(
  deps: RunGeneralResearchDeps,
  input: GeneralResearchRunInput
): Promise<GeneralResearchResult> {
  const substeps: GeneralResearchSubstep[] = []
  const recordSubstep = (text: string) => {
    substeps.push({ text, at: new Date().toISOString() })
    try {
      input.onSubstep(text)
    } catch (err) {
      logger.warn({ err, text }, "general research onSubstep callback threw; swallowing")
    }
  }

  const observer = new ResearchProgressObserver(recordSubstep)
  const provenance = new TurnDigestCollector()
  const sink: { value: { content: string; sources?: SourceItem[] } | null } = { value: null }

  const { signal: runSignal, cleanup } = composeAbortSignal({
    parent: input.signal,
    timeoutMs: Math.max(0, input.deadlineAt - Date.now()),
    timeoutReason: "research deadline",
  })

  const runtime = new AgentRuntime({
    ai: deps.ai,
    model: deps.model,
    modelString: deps.modelString,
    systemPrompt: GENERAL_RESEARCH_SYSTEM_PROMPT,
    messages: [{ role: "user", content: buildUserPrompt(input) }],
    tools: input.tools,
    temperature: deps.temperature ?? GENERAL_RESEARCH_TEMPERATURE,
    maxIterations: deps.maxIterations ?? GENERAL_RESEARCH_MAX_ITERATIONS,
    allowNoMessageOutput: true,
    costContext: input.costContext,
    telemetry: deps.telemetry,
    observers: [observer, provenance],
    sendMessage: async (msg) => {
      sink.value = { content: msg.content, sources: msg.sources }
      return { messageId: "general_research_brief", operation: "created" as const }
    },
    shouldAbort: async () => {
      if (input.signal.aborted) return "user_abort"
      if (Date.now() >= input.deadlineAt) return "timeout"
      return null
    },
    toolSignalProvider: () => runSignal,
    toolGuardian: deps.toolGuardian,
  })

  try {
    const result = await runtime.run()
    const brief = clip(sink.value?.content ?? result.sentContents.at(-1) ?? "")
    const sources = result.sources.slice(0, MAX_RESULT_SOURCES)
    if (!brief) {
      return {
        brief: "",
        sources,
        substeps,
        provenanceStreamIds: [...provenance.provenanceStreamIds],
        partial: true,
        partialReason: "max_iterations",
      }
    }
    return { brief, sources, substeps, provenanceStreamIds: [...provenance.provenanceStreamIds] }
  } catch (err) {
    const aborted = input.signal.aborted
    const timedOut = Date.now() >= input.deadlineAt
    if (aborted || timedOut || isAbortLikeError(err)) {
      const reason: "user_abort" | "timeout" = aborted ? "user_abort" : "timeout"
      recordSubstep(
        reason === "user_abort"
          ? "Stopped on request. Returning partial findings…"
          : "Time budget reached. Returning partial findings…"
      )
      return {
        brief: clip(sink.value?.content ?? ""),
        sources: mergeSourceItems(sink.value?.sources ?? [], observer.sources).slice(0, MAX_RESULT_SOURCES),
        substeps,
        provenanceStreamIds: [...provenance.provenanceStreamIds],
        partial: true,
        partialReason: reason,
      }
    }
    logger.error({ err, workspaceId: input.workspaceId }, "General research failed")
    throw err
  } finally {
    cleanup()
  }
}

function isAbortLikeError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false
  const name = (err as { name?: unknown }).name
  return name === "AbortError" || name === "TimeoutError"
}

function buildUserPrompt(input: GeneralResearchRunInput): string {
  const parts = [`Question:\n${input.query}`]
  if (input.conversationContext?.trim()) {
    parts.push(`Conversation context:\n${input.conversationContext.trim()}`)
  }
  parts.push("Research this now, then call send_message once with your synthesised, cited brief.")
  return parts.join("\n\n")
}

function clip(text: string): string {
  const trimmed = text.trim()
  return trimmed.length > GENERAL_RESEARCH_MAX_BRIEF_CHARS
    ? `${trimmed.slice(0, GENERAL_RESEARCH_MAX_BRIEF_CHARS)}…`
    : trimmed
}
