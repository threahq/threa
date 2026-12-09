import { AgentSessionStatuses } from "@threahq/types"
import type { Pool } from "pg"
import type { AI } from "@threahq/agent-runtime"
import { AgentSessionRepository } from "./session-repository"
import { buildSessionDigest } from "./session-digest"
import { logger } from "../../lib/logger"

export interface EpisodeSummaryServiceDeps {
  pool: Pool
  ai: AI
  modelId: string
  temperature: number
  maxTokens: number
}

const MAX_SUMMARY_CHARS = 600

export class EpisodeSummaryService {
  constructor(private readonly deps: EpisodeSummaryServiceDeps) {}

  async summarize(params: { workspaceId: string; sessionId: string }): Promise<{ written: boolean }> {
    const { workspaceId, sessionId } = params
    const { pool } = this.deps

    const session = await AgentSessionRepository.findById(pool, workspaceId, sessionId)
    if (!session) {
      logger.debug({ sessionId }, "episode summary skipped — session not found")
      return { written: false }
    }
    if (session.status !== AgentSessionStatuses.COMPLETED || session.episodeSummary !== null) {
      return { written: false }
    }

    const digest = await buildSessionDigest(pool, session)
    if (!digest) {
      logger.debug({ sessionId }, "episode summary skipped — no summarizable content")
      return { written: false }
    }
    const transcript = digest.text

    const { value } = await this.deps.ai.generateText({
      model: this.deps.modelId,
      temperature: this.deps.temperature,
      maxTokens: this.deps.maxTokens,
      telemetry: {
        functionId: "agent.episode-summary",
        metadata: { workspace_id: workspaceId, session_id: sessionId },
      },
      context: { workspaceId, sessionId, origin: "system" },
      messages: [
        {
          role: "system",
          content: [
            "You write a terse episode summary of one assistant work session so a future session can recall it.",
            "In 2-3 sentences, past tense, capture: what prompted the session, what the assistant did or found, and what it concluded.",
            "Be concrete — keep specific decisions, facts, and unresolved questions. No preamble, no bullet lists, no meta commentary.",
          ].join(" "),
        },
        { role: "user", content: transcript },
      ],
    })

    const summary = value.trim().slice(0, MAX_SUMMARY_CHARS)
    if (!summary) {
      logger.debug({ sessionId }, "episode summary skipped — model returned empty text")
      return { written: false }
    }

    const written = await AgentSessionRepository.setEpisodeSummary(pool, workspaceId, sessionId, summary)
    logger.info({ sessionId, workspaceId, written }, "episode summary processed")
    return { written }
  }
}
