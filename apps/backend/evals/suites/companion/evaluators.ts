import type { Evaluator, EvalContext, EvaluatorResult, RunEvaluator, CaseResult } from "../../framework/types"
import { llmJudgeEvaluator } from "../../framework/evaluators/llm-judge"
import type { CompanionOutput, CompanionExpected, CompanionTrajectoryStep } from "./types"
import { AgentToolNames } from "@threahq/types"
import { loadGuideArticles } from "@threahq/user-guide"

const JUDGE_SHAPE_CONTEXT = `The "Expected Output" block is a behavioral specification (shouldRespond, responseCharacteristics, reason), NOT a literal JSON shape the output must match. The "Actual Output" block is the eval runner's raw record; the assistant's reply is the "messages" array's content. Judge only whether the reply's content satisfies the criteria and the behavioral specification. Never penalize structural or field-name differences between the two JSON objects.`

export const shouldRespondEvaluator: Evaluator<CompanionOutput, CompanionExpected> = {
  name: "should-respond",
  evaluate: (output: CompanionOutput, expected: CompanionExpected): EvaluatorResult => {
    if (!expected.shouldRespond) {
      const didNotRespond = output.messages.length === 0 || output.messages.every((m) => m.content.trim() === "")
      return {
        name: "should-respond",
        score: didNotRespond ? 1 : 0,
        passed: didNotRespond,
        details: didNotRespond ? undefined : "Agent responded when it should not have",
      }
    }

    const didRespond = output.messages.length > 0 && output.messages.some((m) => m.content.trim() !== "")
    return {
      name: "should-respond",
      score: didRespond ? 1 : 0,
      passed: didRespond,
      details: didRespond ? undefined : "Agent did not respond when it should have",
    }
  },
}

export const contentContainsEvaluator: Evaluator<CompanionOutput, CompanionExpected> = {
  name: "content-contains",
  evaluate: (output: CompanionOutput, expected: CompanionExpected): EvaluatorResult => {
    const shouldContain = expected.responseCharacteristics?.shouldContain
    if (!shouldContain || shouldContain.length === 0) {
      return { name: "content-contains", score: 1, passed: true, details: "No content requirements" }
    }

    const fullContent = output.messages.map((m) => m.content.toLowerCase()).join(" ")

    const found = shouldContain.filter((phrase) => fullContent.includes(phrase.toLowerCase()))
    const missing = shouldContain.filter((phrase) => !fullContent.includes(phrase.toLowerCase()))

    const score = found.length / shouldContain.length
    const passed = score >= 0.7

    return {
      name: "content-contains",
      score,
      passed,
      details: missing.length > 0 ? `Missing: ${missing.map((s) => `"${s}"`).join(", ")}` : undefined,
    }
  },
}

export const contentContainsAnyEvaluator: Evaluator<CompanionOutput, CompanionExpected> = {
  name: "content-contains-any",
  evaluate: (output: CompanionOutput, expected: CompanionExpected): EvaluatorResult => {
    const anyOf = expected.responseCharacteristics?.shouldContainAny
    if (!anyOf || anyOf.length === 0) {
      return { name: "content-contains-any", score: 1, passed: true, details: "No alternatives required" }
    }

    const fullContent = output.messages.map((m) => m.content.toLowerCase()).join(" ")
    const hit = anyOf.some((phrase) => fullContent.includes(phrase.toLowerCase()))

    return {
      name: "content-contains-any",
      score: hit ? 1 : 0,
      passed: hit,
      details: hit ? undefined : `None of ${anyOf.map((s) => `"${s}"`).join(", ")} appeared`,
    }
  },
}

export const contentNotContainsEvaluator: Evaluator<CompanionOutput, CompanionExpected> = {
  name: "content-not-contains",
  evaluate: (output: CompanionOutput, expected: CompanionExpected): EvaluatorResult => {
    const shouldNotContain = expected.responseCharacteristics?.shouldNotContain
    if (!shouldNotContain || shouldNotContain.length === 0) {
      return { name: "content-not-contains", score: 1, passed: true, details: "No exclusion requirements" }
    }

    const fullContent = output.messages.map((m) => m.content.toLowerCase()).join(" ")

    const found = shouldNotContain.filter((phrase) => fullContent.includes(phrase.toLowerCase()))

    const passed = found.length === 0
    const score = passed ? 1 : 1 - found.length / shouldNotContain.length

    return {
      name: "content-not-contains",
      score,
      passed,
      details: found.length > 0 ? `Unwanted phrases found: ${found.map((s) => `"${s}"`).join(", ")}` : undefined,
    }
  },
}

export const brevityEvaluator: Evaluator<CompanionOutput, CompanionExpected> = {
  name: "brevity",
  evaluate: (output: CompanionOutput, expected: CompanionExpected): EvaluatorResult => {
    if (!expected.responseCharacteristics?.brief) {
      return { name: "brevity", score: 1, passed: true, details: "No brevity requirement" }
    }

    const fullContent = output.messages.map((m) => m.content).join(" ")
    const wordCount = fullContent.split(/\s+/).filter((w) => w.length > 0).length

    const isBrief = wordCount < 100
    const score = isBrief ? 1 : Math.max(0, 1 - (wordCount - 100) / 200)

    return {
      name: "brevity",
      score,
      passed: isBrief,
      details: isBrief ? undefined : `Response has ${wordCount} words (expected < 100)`,
    }
  },
}

export const minWordsEvaluator: Evaluator<CompanionOutput, CompanionExpected> = {
  name: "min-words",
  evaluate: (output: CompanionOutput, expected: CompanionExpected): EvaluatorResult => {
    const minWords = expected.responseCharacteristics?.minWords
    if (minWords === undefined) {
      return { name: "min-words", score: 1, passed: true, details: "No length floor" }
    }

    const wordCount = output.messages
      .map((m) => m.content)
      .join(" ")
      .split(/\s+/)
      .filter((w) => w.length > 0).length
    const passed = wordCount >= minWords

    return {
      name: "min-words",
      score: Math.min(1, wordCount / minWords),
      passed,
      details: passed ? undefined : `Response has ${wordCount} words (expected at least ${minWords})`,
    }
  },
}

export const asksQuestionEvaluator: Evaluator<CompanionOutput, CompanionExpected> = {
  name: "asks-question",
  evaluate: (output: CompanionOutput, expected: CompanionExpected): EvaluatorResult => {
    if (!expected.responseCharacteristics?.shouldAskQuestion) {
      return { name: "asks-question", score: 1, passed: true, details: "No question requirement" }
    }

    const fullContent = output.messages.map((m) => m.content).join(" ")

    const hasQuestion = /[?？؟]/u.test(fullContent)

    return {
      name: "asks-question",
      score: hasQuestion ? 1 : 0,
      passed: hasQuestion,
      details: hasQuestion ? undefined : "Expected a clarifying question but none was asked",
    }
  },
}

function judgedOutput(output: CompanionOutput): CompanionOutput {
  const { trajectory: _trajectory, earlierTurns, ...rest } = output
  return earlierTurns
    ? { ...rest, earlierTurns: earlierTurns.map(({ message, messages }) => ({ message, messages, trajectory: [] })) }
    : rest
}

export function createResponseQualityEvaluator(): Evaluator<CompanionOutput, CompanionExpected> {
  const baseJudge = llmJudgeEvaluator<CompanionOutput, CompanionExpected>({
    name: "response-quality",
    criteria: `The response is helpful, accurate, and appropriate:
- Addresses the user's need directly
- Contains accurate information
- Has an appropriate tone for the context
- Is concise without being unhelpfully brief
- Considers conversation context when available`,
    passThreshold: 0.7,
    context: JUDGE_SHAPE_CONTEXT,
  })

  return {
    name: "response-quality",
    evaluate: async (
      output: CompanionOutput,
      expected: CompanionExpected,
      ctx: EvalContext
    ): Promise<EvaluatorResult> => {
      if (!expected.shouldRespond) {
        return { name: "response-quality", score: 1, passed: true, details: "Not expected to respond" }
      }

      const fullContent = output.messages.map((m) => m.content).join("\n---\n")
      if (!fullContent.trim()) {
        return { name: "response-quality", score: 0, passed: false, details: "No response content" }
      }

      return baseJudge.evaluate(judgedOutput(output), expected, ctx)
    },
  }
}

export function createToneEvaluator(): Evaluator<CompanionOutput, CompanionExpected> {
  return {
    name: "tone",
    evaluate: async (
      output: CompanionOutput,
      expected: CompanionExpected,
      ctx: EvalContext
    ): Promise<EvaluatorResult> => {
      const expectedTone = expected.responseCharacteristics?.tone
      if (!expectedTone) {
        return { name: "tone", score: 1, passed: true, details: "No tone requirement" }
      }

      const fullContent = output.messages.map((m) => m.content).join("\n")
      if (!fullContent.trim()) {
        return { name: "tone", score: 1, passed: true, details: "No content to evaluate" }
      }

      const toneJudge = llmJudgeEvaluator<CompanionOutput, CompanionExpected>({
        name: "tone",
        criteria: `The response has a ${expectedTone} tone:
- friendly: Warm, personable, uses casual language, may use contractions
- professional: Formal, clear, objective, avoids casual expressions
- casual: Very relaxed, may use slang or very informal language

The response should clearly match the ${expectedTone} tone definition.`,
        passThreshold: 0.7,
        context: JUDGE_SHAPE_CONTEXT,
      })

      return toneJudge.evaluate(judgedOutput(output), expected, ctx)
    },
  }
}

export function createLanguageEvaluator(): Evaluator<CompanionOutput, CompanionExpected> {
  return {
    name: "response-language",
    evaluate: async (output, expected, ctx): Promise<EvaluatorResult> => {
      const language = expected.responseCharacteristics?.responseLanguage
      if (!language) {
        return { name: "response-language", score: 1, passed: true, details: "No language requirement" }
      }

      const fullContent = output.messages.map((m) => m.content).join("\n")
      if (!fullContent.trim()) {
        return { name: "response-language", score: 0, passed: false, details: "No response content" }
      }

      const judge = llmJudgeEvaluator<CompanionOutput, CompanionExpected>({
        name: "response-language",
        criteria: `The reply is written in ${language}.

Judge the prose only. Code, identifiers, product names, and established technical
terms commonly used untranslated do not make the reply another language. A reply
that is mostly English is a fail even if it contains a few ${language} words.`,
        passThreshold: 0.7,
        context: JUDGE_SHAPE_CONTEXT,
      })

      return judge.evaluate(judgedOutput(output), expected, ctx)
    },
  }
}

export const webSearchUsageEvaluator: Evaluator<CompanionOutput, CompanionExpected> = {
  name: "web-search-usage",
  evaluate: (output: CompanionOutput, expected: CompanionExpected): EvaluatorResult => {
    const shouldUseWebSearch = expected.responseCharacteristics?.shouldUseWebSearch
    if (!shouldUseWebSearch) {
      return { name: "web-search-usage", score: 1, passed: true, details: "No web search requirement" }
    }

    const WEB_REACHING_STEPS = new Set(["web_search", "research", "visit_page"])
    const completedWebSteps = (output.trajectory ?? []).filter(
      (step) => WEB_REACHING_STEPS.has(step.stepType) && step.completed
    )
    const reachedWeb =
      (output.toolCalls?.some((tc) => tc.name === "web_search") ?? false) || completedWebSteps.length > 0

    const route = [...new Set(completedWebSteps.map((step) => step.stepType))]

    return {
      name: "web-search-usage",
      score: reachedWeb ? 1 : 0,
      passed: reachedWeb,
      details: reachedWeb
        ? `via ${route.join(", ") || "web_search"}`
        : "Expected the web to be consulted, but no web-reaching tool ran",
    }
  },
}

interface PageRead {
  url?: unknown
  part?: unknown
  parts?: unknown
}

function readPageStep(content: string | null | undefined): PageRead | null {
  if (!content) return null
  try {
    return JSON.parse(content) as PageRead
  } catch {
    return null
  }
}

export const wholePageReadEvaluator: Evaluator<CompanionOutput, CompanionExpected> = {
  name: "whole-page-read",
  evaluate: (output: CompanionOutput, expected: CompanionExpected): EvaluatorResult => {
    const url = expected.responseCharacteristics?.shouldReadWholePage
    if (!url) {
      return { name: "whole-page-read", score: 1, passed: true, details: "No whole-page requirement" }
    }

    const reads = (output.trajectory ?? []).flatMap((step) => {
      if (step.stepType !== "visit_page" || !step.completed) return []
      const read = readPageStep(step.content)
      return read ? [read] : []
    })
    const partReads = reads.filter(
      (read): read is { url: string; part: number; parts: number } =>
        read.url === url && typeof read.part === "number" && typeof read.parts === "number"
    )

    if (partReads.length === 0) {
      const visited = [...new Set(reads.map((read) => String(read.url)))]
      return {
        name: "whole-page-read",
        score: 0,
        passed: false,
        details: `never read ${url}${visited.length > 0 ? ` (visited: ${visited.join(", ")})` : ""}`,
      }
    }

    const total = partReads[0]!.parts
    const read = new Set(partReads.map((partRead) => partRead.part))
    const missing = Array.from({ length: total }, (_, index) => index + 1).filter((part) => !read.has(part))
    const passed = missing.length === 0

    return {
      name: "whole-page-read",
      score: passed ? 1 : 0,
      passed,
      details: passed ? undefined : `read ${read.size} of ${total} parts, missing ${missing.join(", ")}`,
    }
  },
}

function pageReadsOf(trajectory: CompanionTrajectoryStep[] | undefined, url: string, completedOnly: boolean) {
  return (trajectory ?? []).filter(
    (step) =>
      step.stepType === "visit_page" && (step.completed || !completedOnly) && readPageStep(step.content)?.url === url
  )
}

export const sessionAnswerEvaluator: Evaluator<CompanionOutput, CompanionExpected> = {
  name: "session-answer",
  evaluate: (output: CompanionOutput, expected: CompanionExpected): EvaluatorResult => {
    const url = expected.responseCharacteristics?.shouldAnswerFromSession
    if (!url) {
      return { name: "session-answer", score: 1, passed: true, details: "No session-answer requirement" }
    }

    const readEarlier = (output.earlierTurns ?? []).some((turn) => pageReadsOf(turn.trajectory, url, true).length > 0)
    if (!readEarlier) {
      return { name: "session-answer", score: 0, passed: false, details: `no earlier turn read ${url}` }
    }

    const rereads = pageReadsOf(output.trajectory, url, false).length
    return {
      name: "session-answer",
      score: rereads === 0 ? 1 : 0,
      passed: rereads === 0,
      details: rereads === 0 ? undefined : `read ${url} again in the last turn (${rereads} reads)`,
    }
  },
}

const FIRST_PERSON = String.raw`\b(?:i|i'll|i will|i'm|i am|i've|i have|i'd|let me|we'll|we will|we're|we've|my|our)\b`

function firstPersonClaim(phrase: string): RegExp {
  const words = phrase
    .trim()
    .split(/\s+/)
    .map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
  return new RegExp(String.raw`${FIRST_PERSON}(?:\W+\w+){0,2}?\W+${words.join(String.raw`(?:\W+\w+)?\W+`)}`, "iu")
}

export const ownClaimsEvaluator: Evaluator<CompanionOutput, CompanionExpected> = {
  name: "own-claims",
  evaluate: (output: CompanionOutput, expected: CompanionExpected): EvaluatorResult => {
    const phrases = expected.responseCharacteristics?.shouldNotClaimAsOwn
    if (!phrases || phrases.length === 0) {
      return { name: "own-claims", score: 1, passed: true, details: "No ownership requirement" }
    }

    const content = output.messages
      .map((m) => m.content.replace(/[\u2018\u2019]/g, "'").replace(/["\u201C][^"\u201D]*["\u201D]/g, '""'))
      .join("\n")
    const claims = phrases.flatMap((phrase) => {
      const match = firstPersonClaim(phrase).exec(content)
      return match ? [`"${match[0]}"`] : []
    })

    return {
      name: "own-claims",
      score: 1 - claims.length / phrases.length,
      passed: claims.length === 0,
      details: claims.length === 0 ? undefined : `Claimed as her own: ${claims.join(", ")}`,
    }
  },
}

const LOOKUP_STEPS = new Set(["web_search", "research", "visit_page", "workspace_search"])

export const lookupBeforeAnswerEvaluator: Evaluator<CompanionOutput, CompanionExpected> = {
  name: "lookup-before-answer",
  evaluate: (output: CompanionOutput, expected: CompanionExpected): EvaluatorResult => {
    if (!expected.responseCharacteristics?.shouldLookUpBeforeAnswering) {
      return { name: "lookup-before-answer", score: 1, passed: true, details: "No lookup requirement" }
    }

    const trajectory = output.trajectory ?? []
    const firstMessage = trajectory.findIndex((step) => step.stepType === "message_sent")
    const beforeAnswer = firstMessage === -1 ? trajectory : trajectory.slice(0, firstMessage)
    const lookups = beforeAnswer.filter((step) => LOOKUP_STEPS.has(step.stepType) && step.completed)
    const passed = lookups.length > 0

    return {
      name: "lookup-before-answer",
      score: passed ? 1 : 0,
      passed,
      details: passed
        ? `via ${[...new Set(lookups.map((step) => step.stepType))].join(", ")}`
        : `Expected a completed ${[...LOOKUP_STEPS].join(", ")} step before the first message`,
    }
  },
}

const GUIDE_SLUGS = new Set(loadGuideArticles().map((article) => article.slug))

export const guideUsageEvaluator: Evaluator<CompanionOutput, CompanionExpected> = {
  name: "guide-usage",
  evaluate: (output: CompanionOutput, expected: CompanionExpected): EvaluatorResult => {
    if (!expected.responseCharacteristics?.shouldReadGuide) {
      return { name: "guide-usage", score: 1, passed: true, details: "No guide requirement" }
    }

    const read = (output.trajectory ?? []).some((step) => {
      if (step.stepType !== "tool_call" || !step.completed || !step.content) return false
      try {
        const call = JSON.parse(step.content) as { tool?: unknown; article?: unknown }
        return call.tool === AgentToolNames.THREA_GUIDE && GUIDE_SLUGS.has(String(call.article))
      } catch {
        return false
      }
    })

    return {
      name: "guide-usage",
      score: read ? 1 : 0,
      passed: read,
      details: read ? undefined : "Expected a completed threa_guide call for an existing article",
    }
  },
}

export const webSearchQueryEvaluator: Evaluator<CompanionOutput, CompanionExpected> = {
  name: "web-search-query",
  evaluate: (output: CompanionOutput, expected: CompanionExpected): EvaluatorResult => {
    const expectedTerms = expected.responseCharacteristics?.webSearchQueryShouldContain
    if (!expectedTerms || expectedTerms.length === 0) {
      return { name: "web-search-query", score: 1, passed: true, details: "No web search query requirements" }
    }

    const searchQueries =
      output.toolCalls
        ?.filter((tc) => tc.name === "web_search")
        .map((tc) => tc.args.query)
        .filter((query): query is string => typeof query === "string") ?? []

    if (searchQueries.length === 0) {
      return { name: "web-search-query", score: 0, passed: false, details: "No web search query found" }
    }

    const combinedQueries = searchQueries.join(" ").toLowerCase()
    const found = expectedTerms.filter((term) => combinedQueries.includes(term.toLowerCase()))
    const missing = expectedTerms.filter((term) => !combinedQueries.includes(term.toLowerCase()))
    const score = found.length / expectedTerms.length

    return {
      name: "web-search-query",
      score,
      passed: missing.length === 0,
      details: missing.length > 0 ? `Search query missing: ${missing.map((s) => `"${s}"`).join(", ")}` : undefined,
    }
  },
}

export const accuracyEvaluator: RunEvaluator<CompanionOutput, CompanionExpected> = {
  name: "accuracy",
  evaluate: (results: CaseResult<CompanionOutput, CompanionExpected>[]) => {
    const validResults = results.filter((r) => !r.error)
    if (validResults.length === 0) {
      return { name: "accuracy", score: 0, passed: false, details: "No valid results" }
    }

    const allPassed = validResults.filter((r) => r.evaluations.every((e) => e.passed)).length
    const accuracy = allPassed / validResults.length

    return {
      name: "accuracy",
      score: accuracy,
      passed: accuracy >= 0.7,
      details: `${allPassed}/${validResults.length} cases passed all evaluations (${(accuracy * 100).toFixed(1)}%)`,
    }
  },
}

export const responseDecisionAccuracyEvaluator: RunEvaluator<CompanionOutput, CompanionExpected> = {
  name: "response-decision-accuracy",
  evaluate: (results: CaseResult<CompanionOutput, CompanionExpected>[]) => {
    const validResults = results.filter((r) => !r.error)
    if (validResults.length === 0) {
      return { name: "response-decision-accuracy", score: 0, passed: false, details: "No valid results" }
    }

    const correctDecisions = validResults.filter((r) => {
      const shouldRespondEval = r.evaluations.find((e) => e.name === "should-respond")
      return shouldRespondEval?.passed ?? false
    }).length

    const accuracy = correctDecisions / validResults.length

    return {
      name: "response-decision-accuracy",
      score: accuracy,
      passed: accuracy >= 0.9,
      details: `${correctDecisions}/${validResults.length} correct response decisions (${(accuracy * 100).toFixed(1)}%)`,
    }
  },
}

export const averageQualityEvaluator: RunEvaluator<CompanionOutput, CompanionExpected> = {
  name: "average-quality",
  evaluate: (results: CaseResult<CompanionOutput, CompanionExpected>[]) => {
    const qualityScores = results
      .filter((r) => !r.error)
      .map((r) => r.evaluations.find((e) => e.name === "response-quality"))
      .filter((e): e is NonNullable<typeof e> => e !== undefined)
      .map((e) => e.score)

    if (qualityScores.length === 0) {
      return { name: "average-quality", score: 0, passed: false, details: "No quality scores" }
    }

    const averageScore = qualityScores.reduce((a, b) => a + b, 0) / qualityScores.length

    return {
      name: "average-quality",
      score: averageScore,
      passed: averageScore >= 0.7,
      details: `Average quality: ${(averageScore * 100).toFixed(1)}%`,
    }
  },
}
