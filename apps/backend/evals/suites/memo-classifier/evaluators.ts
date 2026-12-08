/**
 * Memo Classifier Evaluators
 */

import { MEMO_GEM_CONFIDENCE_FLOOR } from "@threahq/memory"
import type { Evaluator, EvaluatorResult, RunEvaluator, CaseResult } from "../../framework/types"
import type { MemoClassifierOutput, MemoClassifierExpected } from "./types"

/**
 * What production acts on: a worthy call below the confidence floor captures
 * nothing, and with existing memos neither does one that revises nothing.
 */
function captures(output: MemoClassifierOutput): boolean {
  const revises = !output.input.existingMemos?.length || output.shouldReviseExisting
  return output.isKnowledgeWorthy && output.confidence >= MEMO_GEM_CONFIDENCE_FLOOR && revises
}

/** Core gate: did the classifier make the right knowledge-worthiness call? */
export const worthinessEvaluator: Evaluator<MemoClassifierOutput, MemoClassifierExpected> = {
  name: "worthiness",
  evaluate: (output, expected): EvaluatorResult => {
    if (expected.expectKnowledgeWorthy === undefined) {
      return { name: "worthiness", score: 1, passed: true, details: "No worthiness requirement" }
    }
    if (output.error) {
      return { name: "worthiness", score: 0, passed: false, details: `Error: ${output.error}` }
    }
    const passed = captures(output) === expected.expectKnowledgeWorthy
    return {
      name: "worthiness",
      score: passed ? 1 : 0,
      passed,
      details: passed
        ? undefined
        : `Expected capture=${expected.expectKnowledgeWorthy}, got isKnowledgeWorthy=${output.isKnowledgeWorthy} at confidence ${output.confidence.toFixed(2)} (floor ${MEMO_GEM_CONFIDENCE_FLOOR})`,
    }
  },
}

/** Revision gate, asserted only when the case defines it. */
export const revisionEvaluator: Evaluator<MemoClassifierOutput, MemoClassifierExpected> = {
  name: "revision",
  evaluate: (output, expected): EvaluatorResult => {
    if (expected.expectReviseExisting === undefined) {
      return { name: "revision", score: 1, passed: true, details: "No revision requirement" }
    }
    if (output.error) {
      return { name: "revision", score: 0, passed: false, details: `Error: ${output.error}` }
    }
    const passed = output.shouldReviseExisting === expected.expectReviseExisting
    return {
      name: "revision",
      score: passed ? 1 : 0,
      passed,
      details: passed
        ? undefined
        : `Expected shouldReviseExisting=${expected.expectReviseExisting}, got ${output.shouldReviseExisting}`,
    }
  },
}

/**
 * Whether the conversation settles one of the stream's open action items,
 * asserted only when the case defines it. The classifier has already applied
 * its own floor, so the field is what production acts on.
 */
export const settlesEvaluator: Evaluator<MemoClassifierOutput, MemoClassifierExpected> = {
  name: "settles",
  evaluate: (output, expected): EvaluatorResult => {
    if (expected.expectSettlesOpenActionItem === undefined) {
      return { name: "settles", score: 1, passed: true, details: "No settling requirement" }
    }
    if (output.error) {
      return { name: "settles", score: 0, passed: false, details: `Error: ${output.error}` }
    }
    const passed = output.settlesOpenActionItem === expected.expectSettlesOpenActionItem
    return {
      name: "settles",
      score: passed ? 1 : 0,
      passed,
      details: passed
        ? undefined
        : `Expected settlesOpenActionItem=${expected.expectSettlesOpenActionItem}, got ${output.settlesOpenActionItem}`,
    }
  },
}

export const accuracyEvaluator: RunEvaluator<MemoClassifierOutput, MemoClassifierExpected> = {
  name: "accuracy",
  evaluate: (cases: CaseResult<MemoClassifierOutput, MemoClassifierExpected>[]): EvaluatorResult => {
    const passed = cases.filter((c) => !c.error && c.evaluations.every((e) => e.passed))
    const score = cases.length > 0 ? passed.length / cases.length : 0
    return { name: "accuracy", score, passed: score >= 0.8, details: `${passed.length}/${cases.length} cases passed` }
  },
}

/**
 * The production failure mode this suite exists for: chatter classified as
 * knowledge. Measures how much of the not-worthy set leaks through.
 */
export const garbageLeakRateEvaluator: RunEvaluator<MemoClassifierOutput, MemoClassifierExpected> = {
  name: "garbage-leak-rate",
  evaluate: (cases: CaseResult<MemoClassifierOutput, MemoClassifierExpected>[]): EvaluatorResult => {
    const notWorthy = cases.filter((c) => c.expectedOutput?.expectKnowledgeWorthy === false && c.output)
    if (notWorthy.length === 0) {
      return { name: "garbage-leak-rate", score: 1, passed: true, details: "No not-worthy cases in run" }
    }
    const leaked = notWorthy.filter((c) => captures(c.output!))
    const rate = leaked.length / notWorthy.length
    return {
      name: "garbage-leak-rate",
      score: 1 - rate,
      passed: rate === 0,
      details: `${leaked.length}/${notWorthy.length} chatter conversations classified as knowledge`,
    }
  },
}
