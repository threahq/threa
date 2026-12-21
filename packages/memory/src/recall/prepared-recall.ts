import type { KnowledgeType, MemoRecallOutcome } from "@threahq/types"
import type { AnalyticsReporter } from "@threahq/backend-common"
import type { MemoAudience } from "../memos/audience"
import type { MemoExplorerService } from "../memos/explorer-service"
import type { RelevanceScorerLike } from "../memos/relevance-scorer"
import { logger } from "@threahq/backend-common"
import { formatInstant } from "@threahq/backend-common"
import { escapeXmlAttr } from "@threahq/backend-common"
import {
  PREPARED_RECALL_CANDIDATE_LIMIT,
  PREPARED_RECALL_MAX_MEMOS,
  PREPARED_RECALL_MIN_SCORE,
  PREPARED_RECALL_QUERY_MAX_CHARS,
  PREPARED_RECALL_TIMEOUT_MS,
  preparedRecallScoringQuery,
  type RecallAsker,
  type RecallConversation,
} from "./config"

export interface RecalledMemo {
  id: string
  title: string
  abstract: string
  knowledgeType: KnowledgeType
  sourceMessageIds: string[]
  ownerUserId: string | null
  dueAt: Date | null
  createdAt: Date
  earliestSourceAt: Date | null
  latestSourceAt: Date | null
  score: number
}

export type RecallSurface = "companion" | "public_api"

export interface PreparedRecallParams {
  workspaceId: string
  invokingUserId: string | undefined
  surface: RecallSurface
  query: string
  accessibleStreamIds: Set<string>
  memoViewerUserId: string | undefined
  memoAudience: MemoAudience
  asker: RecallAsker | undefined
  conversation: RecallConversation | undefined
}

export const PREPARED_RECALL_EVENT = "prepared_recall"

export interface RecallResult {
  outcome: MemoRecallOutcome
  memos: RecalledMemo[]
}

interface Found extends RecallResult {
  candidateCount: number
}

export class PreparedRecall {
  private readonly memoExplorerService: Pick<MemoExplorerService, "search">
  private readonly scorer: RelevanceScorerLike
  private readonly analyticsReporter: AnalyticsReporter
  private readonly timeoutMs: number

  constructor(deps: {
    memoExplorerService: Pick<MemoExplorerService, "search">
    scorer: RelevanceScorerLike
    analyticsReporter: AnalyticsReporter
    timeoutMs?: number
  }) {
    this.memoExplorerService = deps.memoExplorerService
    this.scorer = deps.scorer
    this.analyticsReporter = deps.analyticsReporter
    this.timeoutMs = deps.timeoutMs ?? PREPARED_RECALL_TIMEOUT_MS
  }

  async recall(params: PreparedRecallParams): Promise<RecallResult> {
    const startedAt = Date.now()
    let found: Found = { outcome: "failed", candidateCount: 0, memos: [] }
    let timer: ReturnType<typeof setTimeout> | undefined
    const deadline = new Promise<"timeout">((resolve) => {
      timer = setTimeout(() => resolve("timeout"), this.timeoutMs)
    })
    try {
      const result = await Promise.race([this.find(params), deadline])
      if (result === "timeout") {
        found = { outcome: "timeout", candidateCount: 0, memos: [] }
        logger.warn({ workspaceId: params.workspaceId, timeoutMs: this.timeoutMs }, "Prepared recall timed out")
      } else {
        found = result
      }
    } catch (error) {
      logger.warn({ err: error, workspaceId: params.workspaceId }, "Prepared recall failed")
    } finally {
      clearTimeout(timer)
    }

    const durationMs = Date.now() - startedAt
    if (found.outcome !== "timeout" && found.outcome !== "failed") {
      logger.info(
        {
          workspaceId: params.workspaceId,
          outcome: found.outcome,
          candidateCount: found.candidateCount,
          recalledMemoIds: found.memos.map((memo) => memo.id),
          durationMs,
        },
        "Prepared recall"
      )
    }
    this.analyticsReporter.captureEvent({
      distinctId: `workspace:${params.workspaceId}`,
      event: PREPARED_RECALL_EVENT,
      properties: {
        surface: params.surface,
        outcome: found.outcome,
        candidateCount: found.candidateCount,
        recalledCount: found.memos.length,
        durationMs,
        $process_person_profile: false,
      },
      groups: { workspace: params.workspaceId },
    })
    return { outcome: found.outcome, memos: found.memos }
  }

  private async find(params: PreparedRecallParams): Promise<Found> {
    const { workspaceId, invokingUserId, accessibleStreamIds, memoViewerUserId, memoAudience } = params
    const query = params.query.trim().slice(0, PREPARED_RECALL_QUERY_MAX_CHARS)
    if (!query || accessibleStreamIds.size === 0) return { outcome: "no_candidates", candidateCount: 0, memos: [] }

    const candidates = await this.memoExplorerService.search({
      workspaceId,
      permissions: {
        accessibleStreamIds: [...accessibleStreamIds],
        userId: memoViewerUserId,
        audiences: [memoAudience],
      },
      query,
      limit: PREPARED_RECALL_CANDIDATE_LIMIT,
      mode: "fast",
      semanticDistanceThreshold: null,
    })
    if (candidates.length === 0) return { outcome: "no_candidates", candidateCount: 0, memos: [] }

    const scores = await this.scorer.score(
      preparedRecallScoringQuery(query, params.asker, params.conversation),
      candidates.map(({ memo }) => ({ title: memo.title, abstract: memo.abstract })),
      { workspaceId, userId: invokingUserId }
    )
    if (!scores) return { outcome: "unscored", candidateCount: candidates.length, memos: [] }

    const memos = candidates
      .map(({ memo }, index) => ({
        id: memo.id,
        title: memo.title,
        abstract: memo.abstract,
        knowledgeType: memo.knowledgeType,
        sourceMessageIds: memo.sourceMessageIds,
        ownerUserId: memo.ownerUserId,
        dueAt: memo.dueAt,
        createdAt: memo.createdAt,
        earliestSourceAt: memo.earliestSourceAt,
        latestSourceAt: memo.latestSourceAt,
        score: scores[index],
      }))
      .filter((memo) => memo.score >= PREPARED_RECALL_MIN_SCORE)
      .sort((a, b) => b.score - a.score)
      .slice(0, PREPARED_RECALL_MAX_MEMOS)

    return { outcome: memos.length > 0 ? "recalled" : "nothing_relevant", candidateCount: candidates.length, memos }
  }
}

export function formatRecalledMemosBlock(memos: RecalledMemo[], timezone = "UTC"): string | null {
  if (memos.length === 0) return null
  const entries = memos.map((memo) => {
    const asOf = memo.latestSourceAt ? ` as_of="${formatInstant(memo.latestSourceAt, timezone)}"` : ""
    return `<memo id="${escapeXmlAttr(memo.id)}" title="${escapeXmlAttr(memo.title)}" type="${memo.knowledgeType}"${asOf}>\n${escapeXmlAttr(memo.abstract)}\n</memo>`
  })
  return `## Recalled from memory

Workspace memory retrieved for the latest message before you started. Take what bears on your reply into account without being asked, and say so briefly when it changes your answer. Memos are summaries and can be out of date, so look further when the reply depends on a detail. A memo's as_of is when the newest message it summarizes was posted, and a later message that explicitly changes or reverses what the memo states overrides it. A question, proposal or passing remark does not. Leave out memos that don't bear on the reply.

${entries.join("\n")}`
}
