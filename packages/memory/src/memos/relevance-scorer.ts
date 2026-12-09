import {
  AISpendDeniedError,
  isAbortError,
  rescaleScore,
  scoreAnswer,
  type AI,
  type DecisionQuestion,
} from "@threahq/agent-runtime"
import { logger } from "@threahq/backend-common"
import { z } from "zod"
import { DECISIONS_MODEL_ID } from "../decisions-model"
import { LLM_RELEVANCE_SCORER_TIMEOUT_MS, RELEVANCE_SCORER_TIMEOUT_MS, RELEVANCE_SCORE_LADDER } from "./config"
import type { RerankCandidate, RerankContext } from "./reranker"

export interface RelevanceScorerLike {
  score(query: string, candidates: RerankCandidate[], context: RerankContext): Promise<number[] | null>
}

export interface RelevanceQuestion {
  instructions: (candidateIndex: number) => string
  criteria: readonly string[]
}

const SEARCH_RELEVANCE_QUESTION: RelevanceQuestion = {
  instructions: (index) => `How well does candidate [${index}] in the candidates list answer the search query?`,
  criteria: RELEVANCE_SCORE_LADDER,
}

export class DecisionsRelevanceScorer implements RelevanceScorerLike {
  private readonly ai: AI
  private readonly subject: string
  private readonly question: RelevanceQuestion
  private readonly functionId: string
  private readonly model: string
  private readonly timeoutMs: number

  constructor(config: {
    ai: AI
    subject: string
    question?: RelevanceQuestion
    functionId: string
    model?: string
    timeoutMs?: number
  }) {
    this.ai = config.ai
    this.subject = config.subject
    this.question = config.question ?? SEARCH_RELEVANCE_QUESTION
    this.functionId = config.functionId
    this.model = config.model ?? DECISIONS_MODEL_ID
    this.timeoutMs = config.timeoutMs ?? RELEVANCE_SCORER_TIMEOUT_MS
  }

  async score(query: string, candidates: RerankCandidate[], context: RerankContext): Promise<number[] | null> {
    if (candidates.length === 0) return []

    const controller = new AbortController()
    const timer = setTimeout(
      () => controller.abort(new DOMException("relevance scoring timeout", "TimeoutError")),
      this.timeoutMs
    )

    try {
      const questions: Record<string, DecisionQuestion> = {}
      candidates.forEach((_, index) => {
        questions[questionKey(index)] = {
          type: "score",
          instructions: this.question.instructions(index),
          criteria: [...this.question.criteria],
        }
      })

      const result = await this.ai.generateDecisions({
        model: this.model,
        state: scoringState(this.subject, query, candidates),
        questions,
        abortSignal: controller.signal,
        telemetry: { functionId: this.functionId, metadata: { candidateCount: candidates.length } },
        context: { workspaceId: context.workspaceId, userId: context.userId, origin: "user" },
      })

      return candidates.map((_, index) => rescaleScore(scoreAnswer(result, questionKey(index)), 1))
    } catch (error) {
      if (!isAbortError(error)) throw error
      logger.debug({ workspaceId: context.workspaceId }, "Relevance scoring timed out; leaving candidates unscored")
      return null
    } finally {
      clearTimeout(timer)
    }
  }
}

export class LLMRelevanceScorer implements RelevanceScorerLike {
  private readonly ai: AI
  private readonly subject: string
  private readonly question: RelevanceQuestion
  private readonly functionId: string
  private readonly model: string
  private readonly timeoutMs: number

  constructor(config: {
    ai: AI
    subject: string
    question?: RelevanceQuestion
    functionId: string
    model: string
    timeoutMs?: number
  }) {
    this.ai = config.ai
    this.subject = config.subject
    this.question = config.question ?? SEARCH_RELEVANCE_QUESTION
    this.functionId = config.functionId
    this.model = config.model
    this.timeoutMs = config.timeoutMs ?? LLM_RELEVANCE_SCORER_TIMEOUT_MS
  }

  async score(query: string, candidates: RerankCandidate[], context: RerankContext): Promise<number[] | null> {
    if (candidates.length === 0) return []

    const controller = new AbortController()
    const timer = setTimeout(
      () => controller.abort(new DOMException("relevance scoring timeout", "TimeoutError")),
      this.timeoutMs
    )
    const ladder = this.question.criteria
    const top = ladder.length - 1

    try {
      const questions = candidates.map((_, index) => `${questionKey(index)}: ${this.question.instructions(index)}`)
      const { value } = await this.ai.generateObject({
        model: this.model,
        schema: rungPerCandidateSchema(candidates.length, top),
        abortSignal: controller.signal,
        telemetry: { functionId: this.functionId, metadata: { candidateCount: candidates.length } },
        context: { workspaceId: context.workspaceId, userId: context.userId, origin: "user" },
        messages: [
          {
            role: "system",
            content:
              `You answer one question about each candidate in a list of ${this.subject}. ` +
              "The user message holds a JSON object with the query and the candidates, then the questions, one per candidate. " +
              "Answer each question under its own key with the number of one rung of this ladder, lowest first:\n" +
              ladder.map((rung, index) => `${index}: ${rung}`).join("\n"),
          },
          {
            role: "user",
            content: `${JSON.stringify(scoringState(this.subject, query, candidates))}\n\nQuestions:\n${questions.join("\n")}`,
          },
        ],
      })

      return candidates.map((_, index) => value[questionKey(index)]! / top)
    } catch (error) {
      if (error instanceof AISpendDeniedError) throw error
      if (isAbortError(error)) {
        logger.debug({ workspaceId: context.workspaceId }, "Relevance scoring timed out; leaving candidates unscored")
      } else {
        logger.warn(
          { error, workspaceId: context.workspaceId },
          "Relevance scoring failed; leaving candidates unscored"
        )
      }
      return null
    } finally {
      clearTimeout(timer)
    }
  }
}

function scoringState(subject: string, query: string, candidates: RerankCandidate[]) {
  return {
    subject,
    query,
    candidates: candidates.map((candidate, index) => ({
      index,
      ...(candidate.title === undefined ? {} : { title: candidate.title }),
      text: candidate.abstract,
    })),
  }
}

function rungPerCandidateSchema(candidateCount: number, top: number) {
  const rung = z.number().int().min(0).max(top)
  return z.object(Object.fromEntries(Array.from({ length: candidateCount }, (_, index) => [questionKey(index), rung])))
}

function questionKey(index: number): string {
  return `c${index}`
}
