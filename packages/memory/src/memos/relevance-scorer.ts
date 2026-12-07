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

/**
 * Relevance per candidate rather than an order over them.
 *
 * A permutation says which candidate is better; it cannot say whether any of
 * them is good. A number per candidate is what a relevance floor, an honest
 * "nothing matched" and cluster-ranking-by-best-member are all written against.
 *
 * `null` means no judgment was made. It is deliberately not an array of zeros:
 * a caller that cuts on the scores would empty the result list on every
 * failure, which is exactly the silent degradation INV-11 forbids.
 */
export interface RelevanceScorerLike {
  /** Relevance in [0, 1] aligned to the input order, or null when nothing was judged. */
  score(query: string, candidates: RerankCandidate[], context: RerankContext): Promise<number[] | null>
}

export interface RelevanceQuestion {
  instructions: (candidateIndex: number) => string
  /** The ladder, lowest rung first; the answer is rescaled to [0, 1] across it. */
  criteria: readonly string[]
}

const SEARCH_RELEVANCE_QUESTION: RelevanceQuestion = {
  instructions: (index) => `How well does candidate [${index}] in the candidates list answer the search query?`,
  criteria: RELEVANCE_SCORE_LADDER,
}

/**
 * Scores every candidate in one decisions call: the candidate list is the
 * shared state and each candidate gets its own ladder question, answered in
 * parallel against that one input. Sixty candidates cost one call, which is
 * why this can run on every search where the permutation reranker could not.
 *
 * Reached only by workspaces that have not pinned their AI residency;
 * `ResidencyRoutedRelevanceScorer` owns that choice.
 */
export class DecisionsRelevanceScorer implements RelevanceScorerLike {
  private readonly ai: AI
  private readonly subject: string
  private readonly question: RelevanceQuestion
  private readonly functionId: string
  private readonly model: string
  private readonly timeoutMs: number

  constructor(config: {
    ai: AI
    /** Noun phrase describing the candidates, e.g. "chat messages". */
    subject: string
    /** What each candidate is judged against the query for; defaults to answering it as a search. */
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
      // `fetch` rejects with the reason verbatim, and `isAbortError` matches on
      // the name, so a plain Error here would be routed as a provider failure
      // and trip the breaker. Same reason shape as `research-support.ts`.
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
      // A timeout is this class's own degradation and stops here: the search is
      // better served unscored than slow. Everything else belongs to the caller
      // that routes and holds the breaker, so it propagates.
      if (!isAbortError(error)) throw error
      logger.debug({ workspaceId: context.workspaceId }, "Relevance scoring timed out; leaving candidates unscored")
      return null
    } finally {
      clearTimeout(timer)
    }
  }
}

/**
 * The language-model counterpart, for a deployment that runs no decision model. One structured-output call returns a
 * rung of the same ladder for every candidate, rescaled the same way, so the floors written against the decision
 * scorer keep their meaning.
 *
 * It owns its failures, since no router stands in front of it: a timeout, a provider error or a reply the schema
 * rejects all leave the candidates unscored. A spend denial is rethrown.
 */
export class LLMRelevanceScorer implements RelevanceScorerLike {
  private readonly ai: AI
  private readonly subject: string
  private readonly question: RelevanceQuestion
  private readonly functionId: string
  private readonly model: string
  private readonly timeoutMs: number

  constructor(config: {
    ai: AI
    /** Noun phrase describing the candidates, e.g. "chat messages". */
    subject: string
    /** What each candidate is judged against the query for; defaults to answering it as a search. */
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

/** The input both scorers judge, so a question reads the same against either model. */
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

/**
 * One required key per candidate rather than a list. Asked for a list of 60 rungs, `gpt-6-luna` returned 66 in one
 * run of three, which leaves the whole search unscored; a key per candidate cannot miscount.
 */
function rungPerCandidateSchema(candidateCount: number, top: number) {
  const rung = z.number().int().min(0).max(top)
  return z.object(Object.fromEntries(Array.from({ length: candidateCount }, (_, index) => [questionKey(index), rung])))
}

function questionKey(index: number): string {
  return `c${index}`
}
