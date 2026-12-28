import type { Pool } from "pg"
import type { AI, WebSearchEngine, ConfigResolver, UsageWithCost } from "@threahq/agent-runtime"
import type { ComponentOverrides } from "./config-types"
import type { SimClock } from "./sim-clock"

export interface EvalUsage {
  inputTokens: number
  outputTokens: number
  reasoningTokens?: number
  totalCost: number
}

export interface UsageAccumulator {
  recordUsage(usage: {
    promptTokens?: number
    completionTokens?: number
    reasoningTokens?: number
    totalTokens?: number
    cost?: number
  }): void
  recordModel(modelId: string): void
  getTotal(): EvalUsage
  getModels(): Record<string, number>
}

export function createUsageAccumulator(): UsageAccumulator {
  let inputTokens = 0
  let outputTokens = 0
  let reasoningTokens = 0
  let totalCost = 0
  const models: Record<string, number> = {}

  return {
    recordUsage(usage) {
      inputTokens += usage.promptTokens ?? 0
      outputTokens += usage.completionTokens ?? 0
      reasoningTokens += usage.reasoningTokens ?? 0
      totalCost += usage.cost ?? 0
    },
    recordModel(modelId) {
      models[modelId] = (models[modelId] ?? 0) + 1
    },
    getTotal() {
      return { inputTokens, outputTokens, reasoningTokens, totalCost }
    },
    getModels() {
      return { ...models }
    },
  }
}

export interface SpendGuard {
  readonly signal: AbortSignal
  add(usd: number): void
  stop(reason: Error): void
}

export function createSpendGuard(limitUsd?: number): SpendGuard {
  const controller = new AbortController()
  let spentUsd = 0
  return {
    signal: controller.signal,
    add(usd) {
      spentUsd += usd
      if (limitUsd !== undefined && spentUsd >= limitUsd) {
        controller.abort(new Error(`Spent $${spentUsd.toFixed(2)}, reaching the $${limitUsd} budget: run stopped`))
      }
    },
    stop(reason) {
      controller.abort(reason)
    },
  }
}

export type ModelCallTracker = <T extends { usage?: UsageWithCost }>(
  model: string | undefined,
  call: () => Promise<T>
) => Promise<T>

export interface EvalContext {
  pool: Pool
  ai: AI
  workspaceId: string
  userId: string
  permutation: EvalPermutation
  usage: UsageAccumulator
  trackModelCall: ModelCallTracker
  signal: AbortSignal
  credentials: {
    webSearchEngines: WebSearchEngine[]
  }
  judgeModel?: string
  componentOverrides?: ComponentOverrides
  reusedDatabase?: string
  connectionString?: string
  clock?: SimClock
  configResolver: ConfigResolver
  baseConfigResolver: ConfigResolver
}

export interface EvalPermutation {
  model: string
  temperature?: number
  promptVariant?: string
  runTitle?: string
}

export interface EvalCase<TInput, TExpected> {
  id: string
  name: string
  input: TInput
  expectedOutput: TExpected
  setup?: (ctx: EvalContext) => Promise<void>
  teardown?: (ctx: EvalContext) => Promise<void>
}

export interface EvaluatorResult {
  name: string
  score: number
  passed: boolean
  details?: string
}

export interface Evaluator<TOutput, TExpected> {
  name: string
  evaluate: (output: TOutput, expected: TExpected, ctx: EvalContext) => Promise<EvaluatorResult> | EvaluatorResult
}

export interface RunEvaluator<TOutput, TExpected> {
  name: string
  evaluate: (results: CaseResult<TOutput, TExpected>[]) => Promise<EvaluatorResult> | EvaluatorResult
}

export interface CaseResult<TOutput, TExpected> {
  caseId: string
  caseName: string
  input: unknown
  output: TOutput
  expectedOutput: TExpected
  evaluations: EvaluatorResult[]
  durationMs: number
  error?: Error
}

export interface PermutationResult<TOutput, TExpected> {
  permutation: EvalPermutation
  cases: CaseResult<TOutput, TExpected>[]
  runEvaluations: EvaluatorResult[]
  runs: number
  executedModels: Record<string, number>
  totalDurationMs: number
  usage?: EvalUsage
}

export interface SuiteResult<TOutput, TExpected> {
  suiteName: string
  permutations: PermutationResult<TOutput, TExpected>[]
}

export interface EvalSuite<TInput, TOutput, TExpected> {
  name: string

  description?: string

  cases: EvalCase<TInput, TExpected>[]

  task: (input: TInput, ctx: EvalContext) => Promise<TOutput>

  evaluators: Evaluator<TOutput, TExpected>[]

  runEvaluators?: RunEvaluator<TOutput, TExpected>[]

  defaultPermutations: EvalPermutation[]

  promptVariants?: Record<string, string>

  setup?: (ctx: EvalContext) => Promise<void>

  reusesDatabase?: boolean

  simClock?: Date

  teardown?: (ctx: EvalContext) => Promise<void>
}

export interface RunnerOptions {
  judgeModel?: string
  onSuiteResult?: (results: SuiteResult<unknown, unknown>[]) => Promise<void>
  suite?: string
  cases?: string[]
  model?: string
  temperature?: number
  parallel?: number
  runs?: number
  minPassRate?: number
  fromDatabase?: string
  keepDatabase?: boolean
  jsonOutput?: string
  spend?: SpendGuard
  verbose?: boolean
}

export interface DatabaseOptions {
  label?: string
  from?: string
  keep?: boolean
  simClock?: Date
}
