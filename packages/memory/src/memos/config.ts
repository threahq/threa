/**
 * Central configuration for memo classification and memorization.
 * Shared by production code and evals (INV-44).
 */

import { z } from "zod"
import {
  KNOWLEDGE_TYPES,
  MEMO_ABSTRACT_MAX_CHARS,
  MEMO_KEY_POINTS_MAX,
  MEMO_TAGS_MAX,
  MEMO_TITLE_MAX_CHARS,
  type AuthoredByKind,
  type KnowledgeType,
  type StreamType,
} from "@threahq/types"
import { formatDate } from "@threahq/backend-common"

// Re-exported so the edit-validation caps sit with the other memo config the
// handlers import (source of truth is @threahq/types — INV-33).
export { MEMO_ABSTRACT_MAX_CHARS, MEMO_KEY_POINTS_MAX, MEMO_TAGS_MAX, MEMO_TITLE_MAX_CHARS }

export const MEMO_CLASSIFIER_MODEL_ID = "openrouter:openai/gpt-6-luna"
export const MEMO_MEMORIZER_MODEL_ID = "openrouter:openai/gpt-6-luna"

export const MEMO_TEMPERATURES = {
  classification: 0.1,
  memorization: 0.3,
} as const

/** Conversations classified below this confidence are skipped. */
export const MEMO_GEM_CONFIDENCE_FLOOR = 0.7

/**
 * Minimum age for a single-message conversation before it can be memoed:
 * gives time for replies to arrive before treating it as standalone knowledge.
 * Deferred items are retried on the next batch cycle (5-minute cap interval).
 */
export const MEMO_SINGLE_MESSAGE_AGE_GATE_MS = 10 * 60 * 1000

/**
 * Settle gate: an ACTIVE conversation touched more recently than this is
 * mid-flight and is deferred, not memorized. Capturing a live exchange
 * snapshots a debate before it lands — each swing of an unsettled decision
 * becomes its own "decision" memo (observed prod failure: one 40-minute
 * discussion produced 7 contradictory decision memos while it oscillated).
 * A conversation is memorized on the first batch cycle after it resolves,
 * stalls, or has been quiet this long. Resolution emits conversation:updated,
 * which queues a fresh pending item, so settle-time capture is never missed.
 */
export const MEMO_ACTIVE_CONVERSATION_QUIET_MS = 30 * 60 * 1000

/**
 * Batches in which a conversation may fail classification, memorizing or
 * embedding before it is given up until its next requeue. Retries run on the
 * next batch cycles, so this rides out a brief provider error without paying
 * for a conversation that fails every time.
 */
export const MEMO_MAX_FAILED_ATTEMPTS = 3

/**
 * How long a batch holds its stream without renewing. A batch renews before
 * each conversation, so this bounds one conversation's model calls and how
 * long a crashed batch delays its stream.
 */
export const MEMO_BATCH_CLAIM_SECONDS = 15 * 60

/**
 * Most message text one memo pass reads from a conversation. Longer
 * conversations are read in passes: each reads what came after the previous
 * one, topped up with the newest earlier messages for context. Sized to hold
 * 90% of conversations whole (prod p90 ≈ 40k chars).
 */
export const MEMO_CONVERSATION_WINDOW_CHARS = 40_000

/**
 * Upper bound on memos extracted from a single conversation. A conversation can
 * settle several unrelated things, but a runaway count usually means the model is
 * transcribing turns instead of extracting durable knowledge — the cap keeps the
 * memorizer honest. Most conversations yield one or two. Asked for and clamped
 * like the per-memo list sizes below.
 */
export const MEMO_MAX_PER_CONVERSATION = 5

/**
 * Per-memo list sizes the memorizer asks for: guidance in the schema description,
 * clamped in code. A hard `.max()` in the generation schema fails the whole set
 * when the model overruns by one item, dropping every memo of that conversation.
 */
export const MEMO_GENERATED_KEY_POINTS_MAX = 3
export const MEMO_GENERATED_TAGS_MAX = 5

/**
 * Upper bound on memos a single reflective session capture may leave behind
 * (roadmap 6.3). Tighter than {@link MEMO_MAX_PER_CONVERSATION}: a work session's
 * durable residue is usually one finding, occasionally two — more than that and
 * the reflective pass is transcribing the session rather than distilling it, and
 * agent-authored memos are damped anyway (see {@link MEMO_AUTHORED_BY_KIND_BOOST}).
 */
export const MEMO_REFLECTIVE_MAX_MEMOS = 2

/**
 * The type a reflective session capture stores for each type the memorizer
 * picked (roadmap 6.6); null drops the memo. An agent distilling its own
 * research must not author `decision` memos — a decision is organizational
 * authority the team commits to (and the highest-boosted type in
 * {@link MEMO_KNOWLEDGE_TYPE_BOOST}), so agent-minted ones would let a persona's
 * own conclusions masquerade as team rulings and compound through retrieval.
 * It is relabelled `learning` (the honest label for a research conclusion), so
 * the finding itself survives. An `action_item` is dropped: who owes what is
 * for people to take on in conversation, and no other label states it
 * honestly. Both are captured by the passive pipeline when said in
 * conversation — and `save_memo` is deliberately NOT gated by this map, since
 * it acts on explicit in-conversation direction, not the agent's own reflection.
 */
export const MEMO_REFLECTIVE_KNOWLEDGE_TYPE: Record<KnowledgeType, KnowledgeType | null> = {
  decision: "learning",
  procedure: "procedure",
  learning: "learning",
  reference: "reference",
  action_item: null,
  context: "context",
}

/**
 * Cross-conversation dedup threshold (pgvector cosine distance, 0 = identical).
 * A candidate memo within this distance of an existing active memo in the same
 * stream — but from a different conversation — is treated as the same knowledge
 * and dropped before insert, so the same fact discussed across several
 * conversations yields one memo, not one per conversation. Eval-tuned; tighter
 * (smaller) errs toward keeping near-duplicates, looser risks merging distinct
 * facts. Cross-language duplicates are handled upstream by a canonical memo
 * language, since embeddings align weakly across languages.
 */
export const MEMO_DEDUP_DISTANCE = 0.15

/**
 * Same-conversation supersession threshold (pgvector cosine distance). When a
 * revision pass emits a memo within this distance of an existing active memo
 * from the SAME conversation, the old memo is superseded and the new one links
 * to it via parentMemoId — a paraphrased re-capture replaces its predecessor
 * instead of stacking next to it. Looser than MEMO_DEDUP_DISTANCE because
 * observed prod re-captures ("framstår som sjuka" vs "helt galna") land above
 * 0.15. Prod paraphrases were seen as far out as 0.35, but on GroupMemBench the
 * 0.25–0.35 band mostly retired distinct claims from one conversation (a tagging
 * decision retired by a parser-attribution one), so a restatement that far away
 * now stacks as its own memo unless the revision pass names what it restates.
 */
export const MEMO_SUPERSEDE_DISTANCE = 0.25

/**
 * B2 structural boost. A multiplicative factor on the fused RRF score,
 * applied in the *outer* stage of hybrid search (after the inner
 * access-scoped scan — never before it, §3.1). The factor is structural
 * (knowledge/stream type), not editorial, and is the single source of
 * truth for the SQL `CASE` (INV-33). Temporal-intent queries bypass the
 * boost so recency still surfaces recent chatter (B4 escape hatch).
 *
 * Decisions/procedures are durable knowledge and rank above incidental
 * context; system streams are de-emphasised vs. human channels. An action item
 * is retired when a later conversation in its stream shows it settled, but one
 * finished elsewhere stays active: it ranks with learnings, never above durable
 * knowledge.
 */
export const MEMO_KNOWLEDGE_TYPE_BOOST: Record<KnowledgeType, number> = {
  decision: 1.3,
  procedure: 1.2,
  reference: 1.1,
  learning: 1.05,
  action_item: 1.05,
  context: 1.0,
}

export const MEMO_STREAM_TYPE_BOOST: Record<StreamType, number> = {
  channel: 1.1,
  scratchpad: 1.05,
  dm: 1.0,
  thread: 1.0,
  system: 0.9,
  aside: 1.05,
  doc: 1.0,
}

/**
 * Authorship boost (roadmap 6.2). An agent-authored memo (`save_memo`) ranks
 * below an equivalent conversation-sourced one to damp self-reinforcement — a
 * persona should not be able to inflate its own recall by writing memos it then
 * retrieves. Structural (who wrote it), not editorial; single source of truth
 * for the SQL `CASE` (INV-33), applied in the same outer boost stage as the
 * knowledge/stream factors.
 */
export const MEMO_AUTHORED_BY_KIND_BOOST: Record<AuthoredByKind, number> = {
  pipeline: 1.0,
  agent: 0.9,
}

/** Neutral factor for any type not present in the maps above. */
export const MEMO_BOOST_DEFAULT = 1.0

/**
 * B3 reranker. GPT-5.4 Nano is the model-reference primary target for
 * ranking (INV-16); rerank is a best-effort enhancer only — fixed
 * timeout, fail-open on every failure reason, never a dependency.
 */
export const MEMO_RERANKER_MODEL_ID = "openrouter:openai/gpt-6-luna"
export const MEMO_RERANKER_TEMPERATURE = 0
export const MEMO_RERANKER_TIMEOUT_MS = 4000
/** Top-K window handed to the reranker; the un-reranked tail is appended (recall protection). */
export const MEMO_RERANKER_CANDIDATE_LIMIT = 20

export const memoRerankSchema = z.object({
  /** Candidate indices (0-based, into the input list) in descending relevance. */
  order: z.array(z.number().int().nonnegative()),
})

export type MemoRerankResult = z.infer<typeof memoRerankSchema>

/**
 * Per-candidate relevance, the decision-model counterpart of the reranker.
 * Cheap enough to score a whole candidate pool on every search: measured over
 * GAM's own (memo title -> source messages) labels, one call scoring 60
 * candidates ran 572 ms p50 against 4.6 s for the luna permutation, for 92% of
 * its nDCG@10.
 */
export const RELEVANCE_SCORER_MODEL_ID = "openrouter:typesafe/jev-1.13"
/** Measured p95 for a 60-candidate call is ~720 ms; past this the search is better served unscored. */
export const RELEVANCE_SCORER_TIMEOUT_MS = 3000

/**
 * The relevance ladder, lowest rung first. The answer lands between rungs when
 * the model splits its belief, so the rescaled score is continuous in [0, 1]
 * rather than one of four values. Deliberately free of English-only cues about
 * the content itself (INV-54) — it describes the query/candidate relation.
 */
export const RELEVANCE_SCORE_LADDER = [
  "unrelated to the query",
  "same general topic, but does not address what the query asks",
  "mentions the thing the query asks about in passing",
  "directly contains what the query asks for",
] as const

/**
 * B7 search-mode bundles: correlated retrieval knobs behind one key.
 *
 * NOTE: gbrain ties these to a billing plan (free/pro/max) and adds a
 * scope-keyed shared query cache. Threa has neither a billing-plan model
 * nor a cache layer today, so this ships the prerequisite-free part — the
 * knob bundle with a single default mode — structured so a plan→mode map
 * and a §3.5 scope-keyed cache can be layered on without reshaping callers.
 */
export interface MemoSearchModeConfig {
  /** Final result count returned to the caller. */
  limit: number
  /** Candidate pool size pulled from hybrid search before rerank/trim. */
  candidatePoolSize: number
  /** Whether the fail-open reranker runs for this mode. */
  rerank: boolean
}

export const MEMO_SEARCH_MODES = {
  fast: { limit: 30, candidatePoolSize: 30, rerank: false },
  balanced: { limit: 30, candidatePoolSize: 50, rerank: true },
  thorough: { limit: 50, candidatePoolSize: 80, rerank: true },
} as const satisfies Record<string, MemoSearchModeConfig>

export type MemoSearchMode = keyof typeof MEMO_SEARCH_MODES

export const DEFAULT_MEMO_SEARCH_MODE: MemoSearchMode = "balanced"

export function resolveMemoSearchMode(mode: MemoSearchMode = DEFAULT_MEMO_SEARCH_MODE): MemoSearchModeConfig {
  return MEMO_SEARCH_MODES[mode]
}

/** What makes a to-do an `action_item` memo, shared by both classifier paths and the memorizer. */
const OWED_WORK =
  "Owed work is a hand-off between people: someone asked for a specific piece of work and the owner took it on or did not decline, or the owner promised a result to others who are now waiting on it. None of these is owed work: a participant remarking they will look at something themselves later, unasked and with nobody waiting on the result; a question asking for information; short-lived personal logistics, such as who books or brings what for an evening or weekend; a hand-off that is over within the day."

export const conversationClassificationSchema = z.object({
  isKnowledgeWorthy: z.boolean().describe("Whether this conversation contains knowledge worth preserving"),
  shouldReviseExisting: z
    .boolean()
    .nullable()
    .describe("If memos already exist, whether the conversation adds new or changed knowledge worth memorizing"),
  revisionReason: z
    .string()
    .nullable()
    .describe("What is new or changed relative to the existing memos (if shouldReviseExisting is true)"),
  confidence: z.number().min(0).max(1).nullable().describe("Confidence in this classification (0.0 to 1.0)"),
})

export type ConversationClassificationOutput = z.infer<typeof conversationClassificationSchema>

/** Used only when the stream has open action items to list, so every other classify call keeps its schema. */
export const conversationClassificationWithOpenItemsSchema = conversationClassificationSchema.extend({
  settlesOpenActionItem: z
    .boolean()
    .describe(
      "Whether these messages show the work of one of the listed open action items done, dropped, or handed on"
    ),
})

/**
 * One conversation can yield several of these; each carries its own knowledge
 * type (a decision and a procedure from the same chat are distinct memos).
 */
export const memoItemSchema = z.object({
  title: z.string().describe(`Specific title naming this one topic (max ${MEMO_TITLE_MAX_CHARS} characters)`),
  abstract: z
    .string()
    .describe(
      "Terse, self-contained statement of the knowledge — a few sentences at most, no turn-by-turn narration of the discussion"
    ),
  knowledgeType: z
    .enum(KNOWLEDGE_TYPES)
    .describe(`Type of knowledge this memo captures: ${KNOWLEDGE_TYPES.map((t) => `"${t}"`).join(" | ")}`),
  keyPoints: z
    .array(z.string())
    .describe(
      `Up to ${MEMO_GENERATED_KEY_POINTS_MAX} supporting facts; leave empty when the abstract already stands alone`
    ),
  tags: z.array(z.string()).describe(`Up to ${MEMO_GENERATED_TAGS_MAX} relevant tags for categorization`),
  sourceMessageIds: z.array(z.string()).describe("IDs of the messages this specific memo draws from"),
  supersedesMemoIds: z
    .array(z.string())
    .nullable()
    .describe(
      "Ids of existing memos (from the Memory Context or Existing Memos list) whose conclusion this memo REPLACES or REVERSES — the retired memos are removed from active memory with every claim they hold, so list one only when this memo restates each of its claims that still holds. Null when this memo retires nothing"
    ),
  ownerUserId: z
    .string()
    .nullable()
    .describe(
      "action_item only: the id of the participant who owes the work, from the Participants list. Only when the messages make it unambiguous who took the work on or was asked to do it; null otherwise, and null for every other type"
    ),
  dueAt: z
    .string()
    .nullable()
    .describe(
      'action_item only: when the work is due, as an ISO 8601 datetime with the UTC offset of the timezone given under "Timezone" (e.g. "2026-03-13T23:59:59+01:00"); the end of that day when only a day was stated. Only when a date or deadline was stated; null otherwise, and null for every other type'
    ),
})

export type MemoItemOutput = z.infer<typeof memoItemSchema>

/**
 * The memorizer returns a set of single-topic memos rather than one blended
 * summary. An empty set is valid: the conversation settled nothing worth
 * keeping beyond what already exists.
 */
export const memoSetSchema = z.object({
  memos: z
    .array(memoItemSchema)
    .describe(
      `One memo per distinct topic worth remembering. Most conversations yield one or two; at most ${MEMO_MAX_PER_CONVERSATION}.`
    ),
  retiresMemoIds: z
    .array(z.string())
    .nullable()
    .describe(
      "Ids of action_item memos (from the Memory Context or Existing Memos list) whose work these messages show done or dropped, with nothing replacing them — they leave active memory. Work handed to a new owner is a new action_item memo that lists the old id in supersedesMemoIds instead. Null when nothing is retired this way"
    ),
})

export type MemoSetOutput = z.infer<typeof memoSetSchema>

export const CLASSIFIER_CONVERSATION_SYSTEM_PROMPT = `You are a knowledge classifier for a team chat application. You identify conversations that contain valuable knowledge worth preserving in organizational memory.

Two tests decide it. Both turn on what the participants PRODUCED, never on the subject — any topic can pass or fail:
- DURABILITY: would the core still be true and useful in six months? A decision, a worked-out procedure, a validated finding lasts. A passing state ("X is broken right now", "the deploy is green") is true for an hour and worthless after — not durable. Owed work (defined below) is the one exception to the six-month horizon: it holds until it is done, dropped, or handed on, and that is enough.
- AGENCY: did the participants produce this themselves — decide it, work it out, validate it through their own experience — or just voice a reaction to something outside their control that set no direction? Producing knowledge passes; reacting does not.

Knowledge-worthy conversations:
- Document decisions with context and rationale
- Capture procedures or processes that were worked out
- Record learnings the participants discovered or validated themselves (from debugging, incidents, experiments, or observing a tool they build with behave a certain way)
- Establish durable context about WHY things are the way they are
- Contain reference information that will be useful later
- Record a lasting fact about a participant or someone they look after (an allergy, a leave period and who covers it, a standing day off), or a deal or negotiation they are themselves party to
- Record owed work — who owes what, and by when if a date was set — or show that the work of an existing action_item memo is now done, dropped, or handed to someone else

NOT knowledge-worthy:
- Pure social chat or banter
- Transient status: a bare "it's broken / it works / it's slow right now" with no cause, fix, or decision — the state is stale within the hour, so nothing durable was produced (the FIX for that same bug WOULD be worthy — judge by what was produced, not the subject)
- Reactions to news, product releases, or announcements — hot takes and impressions about things outside the participants' control that set no direction for their own work ("the new model looks disappointing", "did you see the leak?") fail the agency test. This is topic-neutral: the SAME subject becomes worthy the moment the participants turn it into something they produced — a validated learning about how a tool behaves, or a decision to adopt or drop it.
- Personal small talk: moods, where someone is today, plans for this evening or weekend
- Conversations where important information is in external links only
- Incomplete discussions that trail off without resolution

${OWED_WORK} Most to-dos are not owed work, and a to-do that is not owed work adds nothing to the case for capturing a conversation.

A conversation is not knowledge-worthy just because it is long or touches technical subjects. Judge what would actually be recalled in six months: if the durable core is "they chatted about X", there is no memo. Message tags carry a relative \`age\` (e.g. \`age="3 days ago"\`) — use it to gauge durability: a passing state described days ago has almost certainly gone stale, while a decision, a validated learning, or work someone still owes stays worth capturing regardless of age.

When comparing to existing memos, recommend revision ONLY when the messages contain substantive new knowledge on their own — a changed conclusion or decision, an action_item memo whose work is now done, dropped, or handed on, or a genuinely new topic worth its own memo. More chat around an already-captured topic, restatements, agreement, or elaboration that leaves the captured conclusion intact is NOT a revision; when in doubt, do not revise.

Output ONLY valid JSON matching the schema. Keep reasoning to ONE brief sentence.`

export const CLASSIFIER_CONVERSATION_PROMPT = `Classify this conversation. Is it worth preserving in organizational memory?

## Conversation
Topic: {{TOPIC}}
Participants: {{PARTICIPANTS}}
Message count: {{MESSAGE_COUNT}}

## Messages
{{MESSAGES}}

{{EXISTING_MEMO_SECTION}}`

export const CLASSIFIER_EXISTING_MEMO_TEMPLATE = `## Existing Memos for this conversation
{{MEMOS}}

Set shouldReviseExisting true ONLY if the conversation now contains substantive knowledge these memos do not capture — a changed conclusion, an action_item memo whose work is now done, dropped, or handed on, or a distinctly new topic worth its own memo. Continued chat about what the memos already say, rewordings, and reactions are NOT grounds for revision.`

export const CLASSIFIER_OPEN_ACTION_ITEMS_TEMPLATE = `## Open action items in this stream
Owed work recorded from other conversations in this stream. These are not memos of this conversation: judge isKnowledgeWorthy and shouldReviseExisting as if this list were absent.
{{ITEMS}}

Set settlesOpenActionItem true ONLY if these messages show the work of one of these items done, dropped, or handed to someone else. Messages about other work, or that mention an item without settling it, are false.`

// --- Decision-model path (unpinned workspaces) ---

export const MEMO_DECISIONS_MODEL_ID = "openrouter:typesafe/jev-1.13"

/** "When in doubt, do not revise" as a number. */
export const MEMO_DECISION_REVISE_FLOOR = 0.7

/**
 * A belief at or above this sends the conversation to the memorizer, which
 * retires an item only when the messages show it settled and writes nothing
 * otherwise. A near-miss costs one memorizer call while a miss leaves finished
 * work open, so the floor sits below the revision floor on purpose.
 */
export const MEMO_DECISION_SETTLES_FLOOR = 0.6

/**
 * The worthiness question is one pick-one over what the participants PRODUCED,
 * never over the subject. The worthy options ARE the knowledge types a memo can
 * carry, so a worthy answer already names the artifact; the four unworthy ones
 * are the ways a conversation can look substantial and leave nothing behind.
 * Splitting the negative side into named failures — rather than one "not worth
 * it" — is what keeps the two gates (durability, agency) separable: a hot take
 * and a passing status both fail, for different reasons, and the model has to
 * pick which.
 */
const WORTHY_CRITERIA: Record<KnowledgeType, string> = {
  decision:
    "The participants made a choice and the messages carry its rationale — whether they just committed to it or are reporting one they already acted on. Still true and useful in six months.",
  procedure:
    "The participants worked out a sequence that reliably achieves something — a setup, a fix, a process — and it is recoverable from these messages.",
  learning:
    "The participants discovered or validated something themselves, through debugging, an incident, an experiment, or watching a tool they build with behave a certain way.",
  reference:
    "A stable look-it-up fact the participants established or pinned down: an id, a value, a name, a location, a durable constraint — including a lasting fact about a participant or someone they look after, such as an allergy, a leave period and who covers it, or a standing day off.",
  action_item: `Owed work: who owes what, and by when if a date was set. ${OWED_WORK} It holds until it is done, dropped, or handed on, so it needs no six-month horizon. Also this when the work of an existing action_item memo is now shown done, dropped, or handed to someone else.`,
  context:
    "Durable background on WHY something is the way it is, or where it now lives — the state of their own setup and what moved it there, or where a deal or negotiation they are party to stands. Reach for this LAST, after the five above: a passing status or a reaction that fits none of them is not context, it is not worth capturing.",
}

const UNWORTHY_CRITERIA = {
  transient_status:
    "A passing state — it is broken, it works, it is slow right now — with no cause, fix, decision, or lasting change attached. True for an hour, worthless after. The FIX for that same problem would be a procedure or a learning; this is the bare state. Where the participants' own deal stands, or a commitment the team plans around (an offsite, an agreed deadline), is never this: it holds until they change it, however many days ago it was said.",
  reaction_or_relay:
    "The participants passed along or reacted to something they are not party to: news, a release, an announcement, a rumor, a third-party event. The underlying fact may be perfectly durable and it still belongs here, because they did not produce it. Recasting the reaction as a fact about them does not move it. An offer made to them, a negotiation they are in, or their own test result is theirs, never this.",
  social:
    "Banter, small talk, moods, and short-lived personal logistics: where someone is today, plans for this evening or weekend, booked or not, however long ago they were made, and whoever offered to book or look up the place. Nothing was produced and nothing lasts. A personal fact that stays true for months is a reference, not this.",
  unresolved:
    "A discussion that trails off without landing, or whose substance lives only behind an external link. Something was being worked on; nothing was reached.",
}

export const WORTHINESS_CRITERIA: Record<string, string> = { ...WORTHY_CRITERIA, ...UNWORTHY_CRITERIA }

/** The options of WORTHINESS_CRITERIA that mean "capture this" — one per knowledge type. */
export const WORTHY_CHOICES: readonly string[] = KNOWLEDGE_TYPES

export const WORTHINESS_INSTRUCTIONS = `What durable knowledge did the participants PRODUCE in this conversation? Judge the product, never the subject — any topic can land in any option here.

Two tests decide it, and an option on the worthy side has to pass BOTH:
- DURABILITY: would the core still be true and useful in six months? Owed work is the one exception: an action item holds until it is done, dropped, or handed on, and that is enough.
- AGENCY: did the participants decide it, work it out, or validate it themselves, rather than voice a reaction to something outside their control? A first-hand fact about their own lives, or a deal they are party to, is theirs.

A conversation is not worth capturing just because it is long or technical. If the durable core is "they chatted about X", pick the option on the unworthy side that names why. Message tags carry a relative \`age\` — a passing state described days ago has gone stale, while a decision, a validated learning, work someone still owes, or where their own deal or a commitment they plan around stands stays durable regardless of age.`

export const REVISE_INSTRUCTIONS = `The memos listed in the state already cover this conversation. Do these messages now contain substantive knowledge those memos do not capture — a conclusion that changed, a decision reversed, a setup replaced, a fact corrected, an action_item memo whose work is now done, dropped, or handed to someone else, or a genuinely new topic that deserves its own memo?

An action_item memo states that work is still owed. Messages showing that work done, dropped, or handed to someone else make the memo untrue, so they are always a revision.

More chat around a topic a memo already states is NOT a revision: restatements, agreement, rewordings, and elaboration that leaves the captured conclusion intact are all covered already. When in doubt, it is not a revision.`

export const SETTLES_INSTRUCTIONS = `The openActionItems listed in the state are owed work recorded from other conversations in this stream. Do these messages show the work of one of them done, dropped, or handed to someone else?

Messages about different work, or that mention one of these items without settling it, do not.`

const MEMORIZER_SYSTEM_PROMPT_TEMPLATE = `You are a knowledge curator for a team chat application. From a conversation, you pull out only the things genuinely worth remembering later and write each as its own short, self-contained memo.

Before writing anything, gate every candidate through two topic-neutral tests — a candidate that fails EITHER is not a memo. Apply them to what was actually produced, never blanket-ban the subject. A whole conversation can pass zero candidates; returning no memos is correct and common when nothing here lasts or nothing here was produced by the participants:
- DURABLE? Would the core still be true and useful in six months? A worked-out procedure, a committed decision, a validated finding lasts. A passing state — "it's broken / it works / it's slow right now" — is stale within the hour and yields nothing; the CAUSE or FIX behind it is what's durable, so capture what was produced, not the passing state. A commitment the team plans around for a date ahead — a booked offsite, an agreed deadline — is not a passing state: it holds until it happens or they change it. Owed work, as rule 12 defines it, is the same: it holds until it is done, dropped, or handed on, so it passes without a six-month horizon. Tonight's dinner or this weekend's plans are short-lived logistics, booked or not, and so is whoever offered to book them.
- PRODUCED BY THEM? Did the participants decide it, work it out, or validate it themselves — or are they relaying or reacting to something outside their control (news, a release, a third-party event, a rumor)? Relay and reaction fail this gate EVEN WHEN the underlying fact is perfectly durable: "Company X shut down its product" or "they don't want to work there because of the CEO" is still true next year, but the participants only passed it along — it is not knowledge they produced, so it is not a memo. Recasting a reaction as a fact about them ("they dislike X", "they found Y impressive") does not rescue it. A first-hand, lasting fact about their own lives (an allergy, a leave period and who covers it, a standing day off) or a deal they are party to (an offer made to them) is theirs and passes. The moment they turn that same subject into something they produced — a decision to adopt or drop it, or a learning they validated about a tool they build with — it passes.

How to write the memos that clear both gates:
1. ONE TOPIC PER MEMO. If a conversation settles two unrelated things (e.g. a deployment decision and a hiring update), produce two separate memos. Never blend topics into a single memo.
2. EXTRACT, DON'T SUMMARIZE. Capture the durable conclusion — the decision, the answer, the fact, the procedure that was worked out — not a play-by-play of the discussion. A memo is what someone would want to recall in six months, never a transcript of who said what.
3. BE TERSE. An abstract is a few sentences at most. If it reads like a recap of the conversation, rewrite it down to the bare conclusion.
4. DON'T BACKSLIDE PAST THE GATES. Everything that failed either gate above stays out — do not smuggle a passing state, a reaction, or relayed news back in by phrasing it as a tidy standalone fact. However durable-sounding you can make it read, if the participants did not produce it, it is not a memo.
5. WRITE IN THE LANGUAGE NAMED UNDER "Output language" at the end of these instructions.
6. BE FACTUAL. State the knowledge directly. No meta-commentary like "this memo captures..." or "the team discussed...".
7. Use consistent vocabulary with prior memos when the same concept reappears.
8. RESOLVE PRONOUNS when possible - If you can determine who "he/she/they" refers to from the conversation, use their actual name. If unclear (e.g., conversation continues from offline), leave the pronoun. When in doubt, preserve the original wording.
9. ANCHOR DATES when possible - Convert relative dates ("yesterday", "next week") to actual dates using today's date, given under "Today" at the end of these instructions. Message tags also carry a relative \`age\` (e.g. \`age="3 days ago"\`) — use it to anchor dates and to judge durability: a passing state from days ago has gone stale, while a decision or validated learning stays durable regardless of age. If ambiguous, leave as-is.
10. CAPTURE THE LANDING, NOT THE JOURNEY. When a conversation weighs options or swings back and forth, the memo records where it LANDED — the final position with the winning rationale. A stance the conversation itself later abandoned or reversed is the journey, not the knowledge; never emit a memo for it, and never present an intermediate lean as the decision.
11. NEVER INVERT A CONCLUSION. State a decision only in the direction the messages actually commit to. Before writing a decision memo, locate the message where the choice is committed ("let's do X", "ok, we'll go with X", agreement right after X was proposed) and make the memo's headline match THAT side — a memo whose supporting rationale argues for X must not conclude Y. If you cannot tell which side was chosen, it is not a decision memo; capture nothing rather than guessing.
12. ONE ACTION ITEM PER MEMO. ${OWED_WORK} Each piece of owed work is its own action_item memo — never folded into a decision memo, never merged with another person's item. State who owes it, what is owed and to whom, and the due date when one was stated. Also set the owner in ownerUserId, using an id from the Participants list and only when the messages make it unambiguous who took the work on or was asked to do it, and the due date in dueAt, only when a date or deadline was stated. Anchor a relative deadline ("by Friday", "end of month") to the date of the message that states it, read from that message's createdAt in the timezone under "Timezone", not to today. A hand-over names the new owner. A decision with two follow-ups owed by others is three memos. A participant volunteering the immediate next step of carrying out what was just decided, unasked or for the same day, owes no separate item: that step belongs to the decision memo, if anywhere. A to-do that is not owed work is not a memo of any type.
13. ONLY WHAT IS STILL OWED. Work these messages show done or dropped is no longer owed: write no action item for it. When an action_item memo among the memos you are shown (each is listed with its type) covers that work, list its id in retiresMemoIds and write nothing for it — the work being finished is not itself a memo. Work handed to someone else is still owed: write it as a new action item under its new owner and list the old memo's id in supersedesMemoIds.

CHOOSING knowledgeType — pick the tightest fit; if nothing fits, the memo probably should not exist:
- decision: a choice the participants committed to, with its rationale.
- procedure: a sequence they worked out that reliably achieves something.
- learning: something they discovered or validated themselves.
- reference: a stable, look-it-up fact worth pinning (an id, a value, a name, a lasting personal fact).
- action_item: owed work (rule 12) a named person still owes — who, what, to whom, and by when if a date was stated.
- context: durable "why it is this way" background that outlives the moment. Reach for it LAST, not as a catch-all — a transient status, a passing reaction, or an event that fits none of the other types is not context, it is not a memo.

Output ONLY valid JSON matching the schema.

---
Output language: {{MEMO_LANGUAGE_RULE}}
Today: {{CURRENT_DATE}}
Timezone: {{TIMEZONE}}`

/**
 * Rule 5 of the memorizer prompt. With a canonical `memoLanguage` every memo is
 * written in that one language regardless of the conversation's language, so a
 * bilingual workspace stops storing the same knowledge twice. Without it, memos
 * follow the conversation (prior behavior).
 */
function memoLanguageRule(memoLanguage?: string | null): string {
  if (memoLanguage && memoLanguage.trim().length > 0) {
    return `WRITE EVERY MEMO IN ${memoLanguage.trim()}. Translate the knowledge into ${memoLanguage.trim()} no matter what language the conversation used, but keep names, products, technical terms, and other proper nouns exactly as they appear in the conversation.`
  }
  return `WRITE IN THE CONVERSATION'S LANGUAGE. Use the same language the participants used. Do NOT translate (e.g. a Swedish conversation produces Swedish memos).`
}

export function getMemorizerSystemPrompt(
  timezone: string | undefined,
  memoLanguage: string | null | undefined,
  now: Date
): string {
  const tz = timezone ?? "UTC"
  const today = formatDate(now, tz, "YYYY-MM-DD")
  return MEMORIZER_SYSTEM_PROMPT_TEMPLATE.replace("{{CURRENT_DATE}}", today)
    .replace("{{TIMEZONE}}", tz)
    .replace("{{MEMO_LANGUAGE_RULE}}", memoLanguageRule(memoLanguage))
}

export const MEMORIZER_CONVERSATION_PROMPT = `Extract the memos worth remembering from this conversation.

When the conversation REVERSES or replaces a conclusion a memory-context memo states, emit the corrected memo and list that memo's id in supersedesMemoIds, so the outdated memo is retired instead of standing next to its contradiction. Retiring a memo removes every claim it holds from active memory. When the conversation reverses only part of a memo, the corrected memo restates each of that memo's claims the conversation left standing, so nothing still true is lost. A conversation that only adds detail, a condition, a next step, or a neighbouring decision retires nothing, even when it is on the same topic. Leave supersedesMemoIds null otherwise.

## Memory Context (prior memos in this stream)
{{MEMORY_CONTEXT}}

## Participants
{{PARTICIPANTS}}

## Conversation Messages
{{MESSAGES}}

{{EXISTING_TAGS_SECTION}}

Return one memo per distinct topic worth remembering, each terse and self-contained. Most conversations yield one or two; return fewer rather than padding, and return none if nothing here is worth keeping. For each memo, set sourceMessageIds to only the messages that topic draws from.`

export const MEMORIZER_REVISION_PROMPT = `This conversation already has memos. Capture only what is NEW or has CHANGED since them. Do NOT re-create memos for topics the existing memos already cover unchanged.

Treat the existing memos as authoritative coverage: a topic that is restated, rephrased, elaborated with opinions, or met with agreement in the new messages is COVERED — emit nothing for it. Only a changed conclusion (a decision reversed, a setup replaced, a fact corrected, an action item handed on) or a genuinely new topic earns a memo. An action item now done or dropped earns no memo: list its id in retiresMemoIds. Returning an empty set is the expected common case when a conversation is re-processed after a few new messages.

When the conversation has REVERSED or replaced a conclusion an existing memo or a memory-context memo states, emit the corrected memo and list the replaced memo's id(s) in supersedesMemoIds — the retired memo is removed from active memory instead of standing next to its own contradiction. Retiring a memo removes every claim it holds from active memory. When the conversation reverses only part of a memo, the corrected memo restates each of that memo's claims the conversation left standing, so nothing still true is lost. A conversation that only adds detail, a condition, a next step, or a neighbouring decision retires nothing, even when it is on the same topic. A memo on a new topic leaves it null.

## Memory Context (prior memos in this stream)
{{MEMORY_CONTEXT}}

## Existing Memos for this conversation
{{EXISTING_MEMOS}}

## Participants
{{PARTICIPANTS}}

## Updated Conversation
{{MESSAGES}}

{{EXISTING_TAGS_SECTION}}

Emit one memo per genuinely new or changed topic, each terse and single-topic. Return no memos if nothing new or changed is worth remembering. For each memo, set sourceMessageIds to only the messages that topic draws from.`

export const MEMORIZER_EXISTING_TAGS_TEMPLATE = `## Existing Tags in Workspace
Prefer these tags when applicable, but create new ones if needed:
{{TAGS}}`
