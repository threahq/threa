import type { Querier } from "../../db"
import { StreamTypes } from "@threahq/types"
import type { Stream } from "../streams"
import { MessageRepository } from "../messaging"
import { AgentSessionRepository } from "./session-repository"

export const DEFAULT_CONTEXT_WINDOW_MESSAGES = 20

export const CONTEXT_WINDOW_CANDIDATE_CEILING = 200

export const DEFAULT_CONTEXT_WINDOW_CHARS = 80_000

export type ContextEpisode = { kind: "stream" } | { kind: "dm-recency"; continues: boolean }

export interface ContextWindowPolicy {
  episode: ContextEpisode
  maxMessages: number
  maxChars: number
  carryDigests: boolean
}

export interface ResolveContextWindowPolicyParams {
  stream: Stream
  maxMessages?: number
  maxChars?: number
}

export async function resolveContextWindowPolicy(
  db: Querier,
  params: ResolveContextWindowPolicyParams
): Promise<ContextWindowPolicy> {
  const maxMessages = Math.max(1, params.maxMessages ?? CONTEXT_WINDOW_CANDIDATE_CEILING)
  const maxChars = Math.max(1, params.maxChars ?? DEFAULT_CONTEXT_WINDOW_CHARS)

  if (params.stream.type !== StreamTypes.DM) {
    return { episode: { kind: "stream" }, maxMessages, maxChars, carryDigests: true }
  }

  const priorSession = await AgentSessionRepository.findLatestCompletedByStream(
    db,
    params.stream.workspaceId,
    params.stream.id
  )

  if (!priorSession || priorSession.lastSeenSequence === null) {
    return { episode: { kind: "dm-recency", continues: false }, maxMessages, maxChars, carryDigests: false }
  }

  const windowFloor = await MessageRepository.findWindowFloorSequence(
    db,
    params.stream.workspaceId,
    params.stream.id,
    maxMessages
  )
  const continues = windowFloor === null || priorSession.lastSeenSequence >= windowFloor

  return { episode: { kind: "dm-recency", continues }, maxMessages, maxChars, carryDigests: continues }
}
