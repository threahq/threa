import type { Evaluator, EvaluatorResult, RunEvaluator } from "../../framework/types"
import { judgeConclusion } from "../memorizer/evaluators"
import type { CaptureStep, CapturedMemo, LiveCaptureExpected, LiveCaptureOutput } from "./types"

type LiveEvaluator = Evaluator<LiveCaptureOutput, LiveCaptureExpected>

const result = (name: string, failures: string[]): EvaluatorResult => ({
  name,
  score: failures.length === 0 ? 1 : 0,
  passed: failures.length === 0,
  details: failures.length === 0 ? undefined : failures.join("; "),
})

const notChecked = (name: string): EvaluatorResult => ({ name, score: 1, passed: true, details: "not checked" })

const fromLive = (output: LiveCaptureOutput, step: CaptureStep): CapturedMemo[] =>
  step.active.filter((memo) => memo.sourceConversationId === output.liveConversationId)

const titles = (memos: CapturedMemo[]) => memos.map((memo) => `"${memo.title}"`).join(", ")

const stepAt = (output: LiveCaptureOutput, step: number): CaptureStep | undefined =>
  output.steps.find((s) => s.step === step)

const lastStep = (output: LiveCaptureOutput): CaptureStep | undefined => output.steps[output.steps.length - 1]

const seededActionItems = (output: LiveCaptureOutput) =>
  output.seededActive.filter((memo) => memo.knowledgeType === "action_item")

/** A step capture never got through, still queued or given up on, says nothing about what capture decides. */
const drainedEvaluator: LiveEvaluator = {
  name: "drained",
  evaluate: (output) =>
    result("drained", [
      ...(output.seedUncaptured > 0 ? [`${output.seedUncaptured} seed conversation(s) not captured`] : []),
      ...output.steps
        .filter((step) => step.uncaptured > 0)
        .map((step) => `step ${step.step}: ${step.uncaptured} not captured`),
    ]),
}

/** Fails loudly when the seeds left no single open action item, so the case cannot pass vacuously. */
const seedPreconditionEvaluator: LiveEvaluator = {
  name: "seed-precondition",
  evaluate: (output, expected) => {
    if (expected.seededActionItem === undefined) return notChecked("seed-precondition")
    const items = seededActionItems(output)
    return result(
      "seed-precondition",
      items.length === 1
        ? []
        : [
            `seeds left ${items.length} active action items, expected exactly 1: ${titles(items) || titles(output.seededActive) || "no memos"}`,
          ]
    )
  },
}

const seededItemEvaluator: LiveEvaluator = {
  name: "seeded-item",
  evaluate: (output, expected) => {
    if (expected.seededActionItem === undefined) return notChecked("seeded-item")
    const [item] = seededActionItems(output)
    const last = lastStep(output)
    if (!item || !last) return result("seeded-item", ["no seeded action item or no step ran"])
    const active = last.active.some((memo) => memo.id === item.id)
    if (expected.seededActionItem === "not_active") {
      return result("seeded-item", active ? [`"${item.title}" is still active, expected not_active`] : [])
    }
    const owed = last.active.filter((memo) => memo.knowledgeType === "action_item")
    return result(
      "seeded-item",
      owed.length > 0 ? [] : [`"${item.title}" was retired and no action item replaced it: ${titles(last.active)}`]
    )
  },
}

/** Fails when the conversation never held an action item, so a case cannot pass by never capturing one. */
const ownItemSettledEvaluator: LiveEvaluator = {
  name: "own-item-settled",
  evaluate: (output, expected) => {
    if (!expected.ownActionItemSettled) return notChecked("own-item-settled")
    const owed = (step: CaptureStep) => fromLive(output, step).filter((memo) => memo.knowledgeType === "action_item")
    const last = lastStep(output)
    const owedAtEnd = last ? owed(last) : []
    return result("own-item-settled", [
      ...(output.steps.some((step) => owed(step).length > 0)
        ? []
        : ["the conversation never had an active action item of its own"]),
      ...(owedAtEnd.length > 0 ? [`still owed at the end: ${titles(owedAtEnd)}`] : []),
    ])
  },
}

const maxActiveEvaluator: LiveEvaluator = {
  name: "max-active-from-conversation",
  evaluate: (output, expected) => {
    const max = expected.maxActiveFromConversation
    if (max === undefined) return notChecked("max-active-from-conversation")
    return result(
      "max-active-from-conversation",
      output.steps
        .filter((step) => fromLive(output, step).length > max)
        .map((step) => `step ${step.step}: ${titles(fromLive(output, step))}`)
    )
  },
}

const noMemoAtStepsEvaluator: LiveEvaluator = {
  name: "no-memo-at-steps",
  evaluate: (output, expected) => {
    if (!expected.noMemoAtSteps?.length) return notChecked("no-memo-at-steps")
    return result(
      "no-memo-at-steps",
      expected.noMemoAtSteps.flatMap((n) => {
        const step = stepAt(output, n)
        if (!step) return [`step ${n} did not run`]
        const memos = fromLive(output, step)
        return memos.length === 0 ? [] : [`step ${n}: ${titles(memos)}`]
      })
    )
  },
}

const memoByStepEvaluator: LiveEvaluator = {
  name: "memo-by-step",
  evaluate: (output, expected) => {
    if (expected.memoByStep === undefined) return notChecked("memo-by-step")
    const step = stepAt(output, expected.memoByStep)
    if (!step) return result("memo-by-step", [`step ${expected.memoByStep} did not run`])
    return result(
      "memo-by-step",
      fromLive(output, step).length > 0 ? [] : [`no memo from the conversation after step ${expected.memoByStep}`]
    )
  },
}

const quietAfterStepEvaluator: LiveEvaluator = {
  name: "quiet-after-step",
  evaluate: (output, expected) => {
    const after = expected.quietAfterStep
    if (after === undefined) return notChecked("quiet-after-step")
    return result(
      "quiet-after-step",
      output.steps
        .filter((step) => step.step > after && (step.created.length > 0 || step.retired.length > 0))
        .map((step) => `step ${step.step}: created ${step.created.length}, retired ${step.retired.length}`)
    )
  },
}

const supersededByEndEvaluator: LiveEvaluator = {
  name: "superseded-by-end",
  evaluate: (output, expected) => {
    if (expected.supersededByEnd === undefined) return notChecked("superseded-by-end")
    const step = stepAt(output, expected.supersededByEnd)
    const last = lastStep(output)
    if (!step || !last) return result("superseded-by-end", [`step ${expected.supersededByEnd} did not run`])
    const earlier = fromLive(output, step)
    if (earlier.length === 0) {
      return result("superseded-by-end", [`no memo from the conversation after step ${expected.supersededByEnd}`])
    }
    const endIds = new Set(last.active.map((memo) => memo.id))
    const standing = earlier.filter((memo) => endIds.has(memo.id))
    return result("superseded-by-end", standing.length === 0 ? [] : [`still active at the end: ${titles(standing)}`])
  },
}

/** LLM-judged over the live conversation's memos active at the end. */
const conclusionEvaluator: LiveEvaluator = {
  name: "conclusion-direction",
  evaluate: async (output, expected, ctx) => {
    const last = lastStep(output)
    return judgeConclusion(last ? fromLive(output, last) : [], expected, ctx)
  },
}

export const liveCaptureEvaluators: LiveEvaluator[] = [
  drainedEvaluator,
  seedPreconditionEvaluator,
  seededItemEvaluator,
  ownItemSettledEvaluator,
  maxActiveEvaluator,
  noMemoAtStepsEvaluator,
  memoByStepEvaluator,
  quietAfterStepEvaluator,
  supersededByEndEvaluator,
  conclusionEvaluator,
]

/** Share of cases passing every check, with the capture work behind it so cost per step can be read off the run's cost. */
export const liveCaptureRunEvaluator: RunEvaluator<LiveCaptureOutput, LiveCaptureExpected> = {
  name: "live-capture",
  evaluate: (cases) => {
    const passed = cases.filter((c) => !c.error && c.evaluations.every((e) => e.passed))
    const ran = cases.filter((c) => c.output !== undefined)
    const liveSteps = ran.reduce((sum, c) => sum + c.output.steps.length, 0)
    const seedCaptures = ran.reduce((sum, c) => sum + c.output.seedConversationIds.length, 0)
    const score = cases.length > 0 ? passed.length / cases.length : 0
    return {
      name: "live-capture",
      score,
      passed: passed.length === cases.length,
      details: `${passed.length}/${cases.length} cases passed every check · ${liveSteps} live capture steps · ${seedCaptures} seed captures`,
    }
  },
}
