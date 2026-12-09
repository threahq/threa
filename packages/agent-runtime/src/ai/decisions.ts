import { z } from "zod"
import type { UsageWithCost } from "./ai"

export const DECISIONS_ENDPOINTS = {
  openrouter: "https://openrouter.ai/api/alpha/decisions",
  typesafe: "https://api.typesafe.ai/v1/systemone",
} as const

export function isDecisionsModel(model: string): boolean {
  return model.startsWith("typesafe:") || model.includes("typesafe/")
}

export interface NoulQuestion {
  type: "noul"
  instructions: string
}

export interface ChoiceQuestion {
  type: "choice"
  instructions: string
  criteria: Record<string, string>
}

export interface ScoreQuestion {
  type: "score"
  instructions: string
  criteria: string[]
}

export type DecisionQuestion = NoulQuestion | ChoiceQuestion | ScoreQuestion

const choiceAnswerSchema = z.object({
  type: z.literal("choice"),
  choice: z.string(),
  probabilities: z.record(z.string(), z.number()),
  confidence: z.number(),
})

const scoreAnswerSchema = z.object({
  type: z.literal("score"),
  score: z.number(),
  legend: z.record(z.string(), z.string()),
  probabilities: z.record(z.string(), z.number()),
  confidence: z.number(),
})

const noulAnswerSchema = z.object({
  type: z.literal("noul"),
  noul: z.number().min(0).max(1),
})

const answerSchema = z.discriminatedUnion("type", [choiceAnswerSchema, scoreAnswerSchema, noulAnswerSchema])

export type ChoiceAnswer = z.infer<typeof choiceAnswerSchema>
export type ScoreAnswer = z.infer<typeof scoreAnswerSchema>
export type NoulAnswer = z.infer<typeof noulAnswerSchema>
export type DecisionAnswer = z.infer<typeof answerSchema>

const decisionsResponseSchema = z.object({
  answers: z.record(z.string(), answerSchema),
  usage: z
    .object({
      input_tokens: z.number().optional(),
      output_tokens: z.number().optional(),
      cost: z.number().optional(),
    })
    .default({}),
})

export interface DecisionsResult {
  answers: Record<string, DecisionAnswer>
  usage: UsageWithCost
}

export function choiceAnswer(result: DecisionsResult, key: string): ChoiceAnswer {
  return requireAnswer(result, key, "choice") as ChoiceAnswer
}

export function scoreAnswer(result: DecisionsResult, key: string): ScoreAnswer {
  return requireAnswer(result, key, "score") as ScoreAnswer
}

export function noulAnswer(result: DecisionsResult, key: string): number {
  return (requireAnswer(result, key, "noul") as NoulAnswer).noul
}

function requireAnswer(result: DecisionsResult, key: string, type: DecisionAnswer["type"]): DecisionAnswer {
  const answer = result.answers[key]
  if (!answer) {
    throw new Error(`Decision answer "${key}" is missing. Answered: ${Object.keys(result.answers).join(", ")}`)
  }
  if (answer.type !== type) {
    throw new Error(`Decision answer "${key}" is a ${answer.type} question, expected ${type}`)
  }
  return answer
}

export function rescaleScore(answer: ScoreAnswer, max: number): number {
  const levels = Object.keys(answer.legend).length
  if (levels < 2) return 0
  return (answer.score / (levels - 1)) * max
}

function parseJson(raw: string): unknown {
  try {
    return JSON.parse(raw)
  } catch {
    return undefined
  }
}

export const DECISIONS_TIMEOUT_MS = 20_000

const CONTENT_REFUSALS = new Set([400, 403, 413, 422])

export class DecisionsRequestError extends Error {
  constructor(
    readonly status: number,
    body: string
  ) {
    super(`Decisions request failed (${status}): ${body.slice(0, 500)}`)
    this.name = "DecisionsRequestError"
  }

  get refusedContent(): boolean {
    return CONTENT_REFUSALS.has(this.status)
  }
}

export async function requestDecisions(params: {
  endpoint: string
  apiKey: string
  modelId: string
  state: unknown
  questions: Record<string, DecisionQuestion>
  abortSignal?: AbortSignal
  timeoutMs?: number
}): Promise<DecisionsResult> {
  const timeout = AbortSignal.timeout(params.timeoutMs ?? DECISIONS_TIMEOUT_MS)
  const response = await fetch(params.endpoint, {
    method: "POST",
    headers: { Authorization: `Bearer ${params.apiKey}`, "content-type": "application/json" },
    body: JSON.stringify({ model: params.modelId, state: params.state, questions: params.questions }),
    signal: params.abortSignal ? AbortSignal.any([params.abortSignal, timeout]) : timeout,
  })

  const raw = await response.text()
  if (!response.ok) {
    throw new DecisionsRequestError(response.status, raw)
  }

  const parsed = decisionsResponseSchema.safeParse(parseJson(raw))
  if (!parsed.success) {
    throw new Error(`Decisions response did not match the expected shape: ${parsed.error.message}`)
  }

  const { input_tokens: promptTokens, output_tokens: completionTokens, cost } = parsed.data.usage
  return {
    answers: parsed.data.answers,
    usage: {
      promptTokens,
      completionTokens,
      totalTokens:
        promptTokens !== undefined && completionTokens !== undefined ? promptTokens + completionTokens : undefined,
      cost,
    },
  }
}
