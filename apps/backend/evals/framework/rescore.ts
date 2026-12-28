import type { EvalSuite, EvalContext, CaseResult, SuiteResult, PermutationResult } from "./types"
import type { AI, ConfigResolver } from "@threahq/agent-runtime"
import { createSpendGuard, createUsageAccumulator, type SpendGuard } from "./types"
import { createEvalAI, createModelCallTracker, createUsageTrackingAI, printSummary } from "./runner"
import type { Pool } from "pg"

interface StoredReport {
  suites: Array<{
    suiteName: string
    permutations: Array<{
      model: string
      temperature: number | null
      runs: number
      usage: { inputTokens: number; outputTokens: number; reasoningTokens: number; totalCost: number } | null
      totalDurationMs: number
      cases: Array<{
        caseId: string
        caseName: string
        durationsMs?: number[]
        expectedOutput: unknown
        outputs: unknown[]
      }>
    }>
  }>
}

function forbiddenPool(): Pool {
  const refuse = () => {
    throw new Error(
      "An evaluator tried to query the database during --rescore. Rescore replays stored generations only; " +
        "an evaluator that needs live state has to run in a normal eval run."
    )
  }
  return new Proxy({} as Pool, { get: refuse, apply: refuse })
}

export async function rescoreReport(
  reportPath: string,
  allSuites: EvalSuite<unknown, unknown, unknown>[],
  options: {
    judgeModel?: string
    ai?: AI
    spend?: SpendGuard
    onSuite?: (result: SuiteResult<unknown, unknown>) => void
  } = {}
): Promise<SuiteResult<unknown, unknown>[]> {
  const report = (await Bun.file(reportPath).json()) as StoredReport
  const ai = options.ai ?? createEvalAI()
  const spend = options.spend ?? createSpendGuard()
  const reportSink = options.onSuite ?? printSummary
  const results: SuiteResult<unknown, unknown>[] = []

  for (const storedSuite of report.suites) {
    const baseName = storedSuite.suiteName.split(":")[0]!.trim()
    const suite = allSuites.find((s) => s.name === baseName)
    if (!suite) {
      throw new Error(`Report names suite "${baseName}", which is not registered in run.ts`)
    }

    const permutations: PermutationResult<unknown, unknown>[] = []
    for (const storedPerm of storedSuite.permutations) {
      const usage = createUsageAccumulator()
      const credit = { rejections: 0 }
      const trackedAi = createUsageTrackingAI(ai, usage, credit, spend)
      const storedModelResolver: ConfigResolver = {
        resolve: async () => ({ modelId: storedPerm.model }) as never,
      }
      const ctx: EvalContext = {
        pool: forbiddenPool(),
        ai: trackedAi,
        workspaceId: "rescore",
        userId: "rescore",
        permutation: { model: storedPerm.model, temperature: storedPerm.temperature ?? undefined },
        usage,
        trackModelCall: createModelCallTracker(usage, credit, spend),
        signal: spend.signal,
        credentials: { webSearchEngines: [] },
        judgeModel: options.judgeModel,
        configResolver: storedModelResolver,
        baseConfigResolver: storedModelResolver,
      }

      const cases: CaseResult<unknown, unknown>[] = []
      for (const storedCase of storedPerm.cases) {
        const stored = storedCase.outputs ?? []
        if (stored.length === 0) {
          throw new Error(
            `Case ${storedCase.caseId} has no stored output. Reports written before raw-output persistence ` +
              `cannot be rescored — re-run the suite live.`
          )
        }
        const expectedOutput =
          suite.cases.find((item) => item.id === storedCase.caseId)?.expectedOutput ?? storedCase.expectedOutput
        for (const [index, output] of stored.entries()) {
          if (output === null || output === undefined) {
            throw new Error(
              `Case ${storedCase.caseId} run ${index + 1} has no generation (the original run errored on it). ` +
                `Re-run that case live rather than rescoring a turn that never produced output.`
            )
          }
          const evaluations = await Promise.all(
            suite.evaluators.map(async (evaluator) => {
              try {
                return await evaluator.evaluate(output, expectedOutput, ctx)
              } catch (error) {
                return {
                  name: evaluator.name,
                  score: 0,
                  passed: false,
                  details: `Evaluator error: ${error instanceof Error ? error.message : String(error)}`,
                }
              }
            })
          )
          cases.push({
            caseId: storedCase.caseId,
            caseName: storedCase.caseName,
            input: null,
            output,
            expectedOutput,
            evaluations,
            durationMs: storedCase.durationsMs?.[index] ?? 0,
          })
        }
      }

      const runEvaluations = suite.runEvaluators
        ? await Promise.all(suite.runEvaluators.map((e) => e.evaluate(cases)))
        : []

      if (credit.rejections > 0) {
        throw new Error(
          `${credit.rejections} judge call(s) were rejected for insufficient OpenRouter credit or a key spending limit. Every evaluator ` +
            `catches its own errors, so these would have been reported as quality failures — top up and re-run.`
        )
      }
      spend.signal.throwIfAborted()

      const total = usage.getTotal()
      permutations.push({
        permutation: ctx.permutation,
        cases,
        runEvaluations,
        runs: storedPerm.runs,
        executedModels: usage.getModels(),
        totalDurationMs: storedPerm.totalDurationMs,
        usage: {
          inputTokens: total.inputTokens,
          outputTokens: total.outputTokens,
          reasoningTokens: total.reasoningTokens,
          totalCost: total.totalCost,
        },
      })
    }

    const result: SuiteResult<unknown, unknown> = { suiteName: storedSuite.suiteName, permutations }
    reportSink(result)
    results.push(result)
  }

  return results
}
