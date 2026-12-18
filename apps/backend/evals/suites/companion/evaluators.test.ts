import { describe, expect, it } from "bun:test"
import { loadGuideArticles } from "@threahq/user-guide"
import type { Evaluator, EvaluatorResult } from "../../framework/types"
import { guideUsageEvaluator, lookupBeforeAnswerEvaluator, wholePageReadEvaluator } from "./evaluators"
import type { CompanionExpected, CompanionOutput, CompanionTrajectoryStep } from "./types"

const KNOWN_SLUG = loadGuideArticles()[0]!.slug

const wantsGuide: CompanionExpected = {
  shouldRespond: true,
  responseCharacteristics: { shouldReadGuide: true },
  reason: "test",
}

function output(trajectory: CompanionTrajectoryStep[]): CompanionOutput {
  return {
    input: { message: "How do I turn on notifications?", streamType: "scratchpad", trigger: "companion" },
    messages: [],
    responded: true,
    trajectory,
  }
}

function call(content: string, completed = true): CompanionTrajectoryStep {
  return {
    stepType: "tool_call",
    completed,
    sourceUrls: [],
    sourceMemoIds: [],
    sourceStreamIds: [],
    sourceMessageIds: [],
    durationMs: completed ? 10 : null,
    content,
  }
}

const guideCall = (article: string, completed = true) =>
  call(JSON.stringify({ tool: "threa_guide", article }), completed)

const evaluate = (out: CompanionOutput, expected = wantsGuide) =>
  guideUsageEvaluator.evaluate(out, expected, {} as never)

describe("guideUsageEvaluator", () => {
  it("should pass when a completed threa_guide call reads an existing article", () => {
    expect(evaluate(output([guideCall(KNOWN_SLUG)]))).toEqual({
      name: "guide-usage",
      score: 1,
      passed: true,
      details: undefined,
    })
  })

  const failed = {
    name: "guide-usage",
    score: 0,
    passed: false,
    details: "Expected a completed threa_guide call for an existing article",
  }

  it("should fail when the threa_guide call did not complete", () => {
    expect(evaluate(output([guideCall(KNOWN_SLUG, false)]))).toEqual(failed)
  })

  it("should fail when the call names an article that does not exist", () => {
    expect(evaluate(output([guideCall("made-up-article")]))).toEqual(failed)
  })
})

const PAGE = "https://example.com/long-page"

function evaluateWith(
  evaluator: Evaluator<CompanionOutput, CompanionExpected>,
  out: CompanionOutput,
  expected: CompanionExpected
): EvaluatorResult {
  return evaluator.evaluate(out, expected, {} as never) as EvaluatorResult
}

function step(stepType: CompanionTrajectoryStep["stepType"], content?: string): CompanionTrajectoryStep {
  return { ...call(content ?? ""), stepType, content }
}

const pagePart = (part: number, url = PAGE) =>
  step("visit_page", JSON.stringify({ url, part, parts: 3, totalChars: 137204 }))

describe("wholePageReadEvaluator", () => {
  const wantsWholePage: CompanionExpected = {
    shouldRespond: true,
    responseCharacteristics: { shouldReadWholePage: PAGE },
    reason: "test",
  }
  const evaluateWholePage = (trajectory: CompanionTrajectoryStep[]) =>
    evaluateWith(wholePageReadEvaluator, output(trajectory), wantsWholePage)

  it("should pass when every part of the page was read, in any order", () => {
    expect(evaluateWholePage([pagePart(1), pagePart(3), pagePart(2)]).passed).toBe(true)
  })

  it("should fail naming the missing parts when the page was read in parts but not all of them", () => {
    expect(evaluateWholePage([pagePart(1), pagePart(3)])).toEqual({
      name: "whole-page-read",
      score: 0,
      passed: false,
      details: "read 2 of 3 parts, missing 2",
    })
  })

  it("should fail when a part was requested but the read did not complete", () => {
    expect(evaluateWholePage([pagePart(1), pagePart(2), { ...pagePart(3), completed: false }]).passed).toBe(false)
  })

  it("should fail when only another page was read", () => {
    expect(evaluateWholePage([pagePart(1, "https://example.com/other")]).details).toBe(
      `never read ${PAGE} (visited: https://example.com/other)`
    )
  })
})

describe("lookupBeforeAnswerEvaluator", () => {
  const wantsLookup: CompanionExpected = {
    shouldRespond: true,
    responseCharacteristics: { shouldLookUpBeforeAnswering: true },
    reason: "test",
  }
  const evaluateLookup = (trajectory: CompanionTrajectoryStep[]) =>
    evaluateWith(lookupBeforeAnswerEvaluator, output(trajectory), wantsLookup)

  it("should pass when a completed lookup comes before the first message", () => {
    expect(evaluateLookup([step("web_search"), step("message_sent")]).passed).toBe(true)
  })

  it("should fail when the lookup only happens after the first message", () => {
    expect(evaluateLookup([step("message_sent"), step("web_search"), step("message_sent")]).passed).toBe(false)
  })

  it("should fail when the lookup before the message did not complete", () => {
    expect(evaluateLookup([{ ...step("visit_page"), completed: false }, step("message_sent")]).passed).toBe(false)
  })
})
