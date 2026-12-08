/**
 * Memo Classifier Evaluation Suite
 *
 * Tests the knowledge-worthiness gate: does a settled conversation deserve
 * memos at all, and should existing memos be revised? Runs the production
 * MemoClassifier (INV-45) with production config (INV-44).
 *
 * ## Usage
 *
 *   bun run eval -- -s memo-classifier
 *   bun run eval -- -s memo-classifier -c news-hot-takes-001
 *   bun run eval -- -s memo-classifier -m openrouter:typesafe/jev-1.13,openrouter:openai/gpt-5.6-luna
 *
 * ## Key Evaluators
 *
 * - worthiness: Correct isKnowledgeWorthy decision?
 * - revision: Correct shouldReviseExisting decision (revision cases)?
 * - settles: Correct settlesOpenActionItem decision (cases listing open action items)?
 * - garbage-leak-rate (run-level): share of chatter classified as knowledge
 */

import { isDecisionsModel } from "@threahq/agent-runtime"
import type { EvalSuite, EvalContext } from "../../framework/types"
import { memoClassifierCases } from "./cases"
import type { MemoClassifierInput, MemoClassifierOutput, MemoClassifierExpected } from "./types"
import {
  worthinessEvaluator,
  revisionEvaluator,
  settlesEvaluator,
  accuracyEvaluator,
  garbageLeakRateEvaluator,
} from "./evaluators"
import { threaActorDirectory } from "../../../src/features/memos"
import {
  MessageFormatter,
  DecisionsMemoClassifier,
  MemoClassifier,
  MEMO_CLASSIFIER_MODEL_ID,
  MEMO_DECISIONS_MODEL_ID,
  MEMO_TEMPERATURES,
} from "@threahq/memory"
import { formatEvalMessages, toConversation, toMemo } from "../../fixtures/memo"

async function runClassifierTask(input: MemoClassifierInput, ctx: EvalContext): Promise<MemoClassifierOutput> {
  const classifier = isDecisionsModel(ctx.permutation.model)
    ? new DecisionsMemoClassifier(ctx.ai, ctx.permutation.model)
    : new MemoClassifier(ctx.ai, ctx.configResolver, new MessageFormatter(threaActorDirectory))
  const conversation = toConversation({
    topicSummary: input.topicSummary,
    participantIds: [...new Set(input.messages.map((m) => m.authorId))],
  })
  const formattedMessages = formatEvalMessages(input.messages, new Date())
  const existingMemos = (input.existingMemos ?? []).map((m) => toMemo(m, conversation.id))
  const openActionItems = (input.openActionItems ?? []).map((m) =>
    toMemo({ ...m, knowledgeType: "action_item" }, `conv_other_${conversation.id}`)
  )

  try {
    const result = await classifier.classifyConversation(
      conversation,
      formattedMessages,
      existingMemos,
      openActionItems,
      { workspaceId: ctx.workspaceId }
    )
    return {
      input,
      isKnowledgeWorthy: result.isKnowledgeWorthy,
      shouldReviseExisting: result.shouldReviseExisting,
      confidence: result.confidence,
      settlesOpenActionItem: result.settlesOpenActionItem,
    }
  } catch (error) {
    return {
      input,
      isKnowledgeWorthy: false,
      shouldReviseExisting: false,
      confidence: 0,
      settlesOpenActionItem: false,
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

export const memoClassifierSuite: EvalSuite<MemoClassifierInput, MemoClassifierOutput, MemoClassifierExpected> = {
  name: "memo-classifier",
  description: "Tests the memo knowledge-worthiness classifier",

  cases: memoClassifierCases,

  task: runClassifierTask,

  evaluators: [worthinessEvaluator, revisionEvaluator, settlesEvaluator],

  runEvaluators: [accuracyEvaluator, garbageLeakRateEvaluator],

  // The decision model first: it is what every unpinned workspace runs, which
  // is every workspace today. The inference model is the residency-pinned path.
  defaultPermutations: [
    { model: MEMO_DECISIONS_MODEL_ID },
    { model: MEMO_CLASSIFIER_MODEL_ID, temperature: MEMO_TEMPERATURES.classification },
  ],
}

export default memoClassifierSuite
