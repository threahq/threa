import {
  TURN_DIGEST_INJECT_COUNT,
  formatTurnDigestsForPrompt,
  parseTurnDigestStepContent,
  type TurnDigestPromptEntry,
} from "@threahq/agent-runtime"
import type { Querier } from "../../../db"
import { AgentSessionRepository, type RecentDigestStep } from "../session-repository"

export interface CarriedPromptBlock {
  text: string | null
  sourceStreamIds: string[]
}

export function buildTurnDigestPromptBlock(
  rows: RecentDigestStep[],
  accessibleStreamIds: Set<string> | null,
  audienceBrowses: boolean
): CarriedPromptBlock {
  const entries: TurnDigestPromptEntry[] = []
  for (const row of [...rows].reverse()) {
    const digest = parseTurnDigestStepContent(row.step.content)
    if (!digest) continue
    const inaccessible = digest.sourceStreamIds.some((id) => !accessibleStreamIds?.has(id))
    if (inaccessible) continue
    if (!audienceBrowses && digest.audienceBrowses !== false) continue
    entries.push({
      completedAt: (row.sessionCompletedAt ?? row.sessionCreatedAt).toISOString(),
      digest,
    })
  }
  return {
    text: formatTurnDigestsForPrompt(entries),
    sourceStreamIds: entries.flatMap((entry) => entry.digest.sourceStreamIds),
  }
}

export async function loadTurnDigestPromptBlock(
  db: Querier,
  params: {
    workspaceId: string
    streamId: string
    personaId: string
    accessibleStreamIds: Set<string> | null
    memoAudienceBrowses: boolean
  }
): Promise<CarriedPromptBlock> {
  const rows = await AgentSessionRepository.findRecentDigestStepsByStream(db, params.workspaceId, {
    streamId: params.streamId,
    personaId: params.personaId,
    limit: TURN_DIGEST_INJECT_COUNT,
  })
  return buildTurnDigestPromptBlock(rows, params.accessibleStreamIds, params.memoAudienceBrowses)
}
