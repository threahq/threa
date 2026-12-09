import type { Pool } from "pg"
import { parseTurnDigestStepContent } from "@threahq/agent-runtime"
import { AgentStepTypes, AuthorTypes, type TurnDigestStepContent } from "@threahq/types"
import { MessageRepository } from "../messaging"
import { AgentSessionRepository, type AgentSession } from "./session-repository"

export interface SessionDigest {
  text: string
  hasResearch: boolean
  anchorMessageId: string | null
  requiresBrowse: boolean
  participantUserIds: string[]
  citedStreamIds: string[]
  citedMessageIds: string[]
}

export async function buildSessionDigest(pool: Pool, session: AgentSession): Promise<SessionDigest | null> {
  const sections: string[] = []
  const participantUserIds = new Set<string>()

  const trigger = session.triggerMessageId
    ? await MessageRepository.findById(pool, session.workspaceId, session.triggerMessageId)
    : null
  if (trigger) {
    if (trigger.authorType === AuthorTypes.USER) participantUserIds.add(trigger.authorId)
    if (trigger.contentMarkdown.trim()) sections.push(`Trigger message:\n${trigger.contentMarkdown.trim()}`)
  }

  const steps = await AgentSessionRepository.findStepsBySession(pool, session.workspaceId, session.id)
  const digests = steps
    .filter((s) => s.stepType === AgentStepTypes.TURN_DIGEST)
    .map((s) => parseTurnDigestStepContent(s.content))
    .filter((d): d is TurnDigestStepContent => d !== null)
  const hasResearch = digests.length > 0
  if (hasResearch) {
    sections.push(`What the assistant researched:\n${digests.map((d) => d.findings.trim()).join("\n\n")}`)
  }

  let anchorMessageId: string | null = trigger ? trigger.id : null
  if (session.sentMessageIds.length > 0) {
    const sent = await MessageRepository.findByIds(pool, session.workspaceId, session.sentMessageIds)
    const replies: string[] = []
    for (const id of session.sentMessageIds) {
      const msg = sent.get(id)
      if (!msg) continue
      if (msg.authorType === AuthorTypes.USER) participantUserIds.add(msg.authorId)
      if (msg.contentMarkdown.trim()) replies.push(msg.contentMarkdown.trim())
    }
    if (!anchorMessageId) {
      const lastRealReply = [...session.sentMessageIds].reverse().find((id) => sent.has(id))
      anchorMessageId = lastRealReply ?? null
    }
    if (replies.length > 0) sections.push(`What the assistant replied:\n${replies.join("\n\n")}`)
  }

  if (sections.length === 0) return null

  return {
    text: sections.join("\n\n"),
    hasResearch,
    anchorMessageId,
    requiresBrowse: digests.some((d) => d.audienceBrowses !== false),
    participantUserIds: Array.from(participantUserIds),
    citedStreamIds: [...new Set(digests.flatMap((d) => d.sourceStreamIds))],
    citedMessageIds: [...new Set(digests.flatMap((d) => d.sources.flatMap((s) => (s.messageId ? [s.messageId] : []))))],
  }
}
