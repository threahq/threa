import { describe, it, expect } from "bun:test"
import type { EvalContext, CaseResult, EvaluatorResult } from "../../framework/types"
import { writeDecisionEvaluator, briefContentEvaluator, chitchatNoWriteRateEvaluator } from "./evaluators"
import type { BriefCorrectionInput, BriefCorrectionOutput, BriefCorrectionExpected } from "./types"

// The deterministic and run-level evaluators are pure functions of the readback,
// so they are gradeable without the live agent. The LLM-judged briefContent
// evaluator needs a real ctx.ai and is exercised by the `/eval` run.

const ctx = {} as EvalContext

type JudgeVerdict = { assertsRequired: boolean | null; stillAssertsForbidden: boolean | null }

/**
 * An EvalContext whose `ai.generateObject` returns a fixed judge verdict (or
 * throws), so briefContentEvaluator's requiredOk/forbiddenOk logic is testable
 * without a live model. Throwing when a verdict isn't expected proves the early
 * returns don't reach the model.
 */
function judgeCtx(verdict: JudgeVerdict | Error): EvalContext {
  return {
    ai: {
      generateObject: async () => {
        if (verdict instanceof Error) throw verdict
        return { value: { ...verdict, reasoning: "stub" } }
      },
    },
  } as unknown as EvalContext
}

function output(over: Partial<BriefCorrectionOutput>): BriefCorrectionOutput {
  return {
    input: { category: "chitchat", message: "hi" } as BriefCorrectionInput,
    wrote: false,
    briefContent: null,
    briefVersion: 0,
    revisionCount: 0,
    revisionsBefore: 0,
    ...over,
  }
}

function caseResult(
  out: BriefCorrectionOutput,
  expected: BriefCorrectionExpected,
  evaluations: EvaluatorResult[] = []
): CaseResult<BriefCorrectionOutput, BriefCorrectionExpected> {
  return {
    caseId: "c",
    caseName: "c",
    input: out.input,
    output: out,
    expectedOutput: expected,
    evaluations,
    durationMs: 0,
    error: out.error ? new Error(out.error) : undefined,
  }
}

describe("writeDecisionEvaluator", () => {
  it("fails when a write was expected but did not happen", () => {
    const r = writeDecisionEvaluator.evaluate(output({ wrote: false }), { shouldWrite: true }, ctx) as EvaluatorResult
    expect(r.passed).toBe(false)
  })

  it("fails when the brief was written on a chitchat turn", () => {
    const r = writeDecisionEvaluator.evaluate(output({ wrote: true }), { shouldWrite: false }, ctx) as EvaluatorResult
    expect(r.passed).toBe(false)
  })
})

describe("briefContentEvaluator", () => {
  const withBrief = (over: Partial<BriefCorrectionOutput> = {}) =>
    output({ wrote: true, briefContent: "# Brief\n\n- a fact", revisionCount: 1, ...over })

  it("fails when the required fact is not asserted", async () => {
    const r = (await briefContentEvaluator.evaluate(
      withBrief(),
      { shouldWrite: true, briefMustState: "a fact" },
      judgeCtx({ assertsRequired: false, stillAssertsForbidden: null })
    )) as EvaluatorResult
    expect(r.passed).toBe(false)
  })

  it("fails a reversal when the old fact is still asserted (appended, not replaced)", async () => {
    const r = (await briefContentEvaluator.evaluate(
      withBrief(),
      { shouldWrite: true, briefMustState: "Postgres", briefMustNotState: "MySQL" },
      judgeCtx({ assertsRequired: true, stillAssertsForbidden: true })
    )) as EvaluatorResult
    expect(r.passed).toBe(false)
  })

  it("fails closed when the forbidden-fact verdict is indeterminate (null)", async () => {
    const r = (await briefContentEvaluator.evaluate(
      withBrief(),
      { shouldWrite: true, briefMustState: "Postgres", briefMustNotState: "MySQL" },
      judgeCtx({ assertsRequired: true, stillAssertsForbidden: null })
    )) as EvaluatorResult
    expect(r.passed).toBe(false)
  })
})

describe("chitchatNoWriteRateEvaluator (roadmap 4.4 gate)", () => {
  it("fails below the 0.9 floor when a chitchat turn wrote the brief", () => {
    const cases = [
      caseResult(output({ wrote: false }), { shouldWrite: false }),
      caseResult(output({ wrote: false }), { shouldWrite: false }),
      caseResult(output({ wrote: true }), { shouldWrite: false }),
    ]
    const r = chitchatNoWriteRateEvaluator.evaluate(cases) as EvaluatorResult
    expect(r.score).toBeCloseTo(2 / 3)
    expect(r.passed).toBe(false)
  })
})
