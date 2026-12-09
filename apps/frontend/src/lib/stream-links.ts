import { toast } from "sonner"
import { BLOCK_ID_PATTERN } from "@threahq/types"
import { createConversationPanelId } from "@/contexts/panel-context"
import { readablePanelParam } from "./panel-tabs"

export function buildStreamLink(workspaceId: string, streamId: string): string {
  return `${window.location.origin}/w/${workspaceId}/s/${streamId}`
}

export function buildMessageLink(workspaceId: string, streamId: string, messageId: string): string {
  return `${buildStreamLink(workspaceId, streamId)}?m=${messageId}`
}

export function buildStreamConnectionInviteLink(token: string): string {
  return `${window.location.origin}/connections/${encodeURIComponent(token)}`
}

export function buildDelegationLink(workspaceId: string, delegationId: string): string {
  return `${window.location.origin}${buildDelegationPath(workspaceId, delegationId)}`
}

export function buildDelegationPath(workspaceId: string, delegationId: string): string {
  return `/w/${workspaceId}/delegations/${delegationId}`
}

export function buildAIUsagePath(workspaceId: string): string {
  return `/w/${workspaceId}/admin/ai-usage`
}

export function buildConversationLink(workspaceId: string, conversationId: string, messageId?: string): string {
  return `${window.location.origin}${buildConversationPanelPath(workspaceId, conversationId, messageId)}`
}

export function buildConversationPanelPath(workspaceId: string, conversationId: string, messageId?: string): string {
  const params = new URLSearchParams({ panel: createConversationPanelId(conversationId) })
  if (messageId) params.set("m", messageId)
  return `/w/${workspaceId}/board?${readablePanelParam(params.toString())}`
}

export async function copyStreamLink(workspaceId: string, streamId: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(buildStreamLink(workspaceId, streamId))
    toast.success("Link copied") // INV-63-allow: clipboard copy from a menu/shortcut has no inline anchor
  } catch {
    toast.error("Failed to copy link")
  }
}

export async function copyConversationLink(
  workspaceId: string,
  conversationId: string,
  messageId?: string
): Promise<void> {
  try {
    await navigator.clipboard.writeText(buildConversationLink(workspaceId, conversationId, messageId))
    toast.success("Link copied") // INV-63-allow: clipboard copy from a menu/shortcut has no inline anchor
  } catch {
    toast.error("Failed to copy link")
  }
}

export function matchesDeepLinkTarget(event: { id: string; payload: unknown }, target: string): boolean {
  return (event.payload as { messageId?: string })?.messageId === target || event.id === target
}

export function splitThreadAnchor(anchorId: string | null | undefined): {
  blockId: string | null
  eventAnchorId: string | null
} {
  if (!anchorId) return { blockId: null, eventAnchorId: null }
  return BLOCK_ID_PATTERN.test(anchorId)
    ? { blockId: anchorId, eventAnchorId: null }
    : { blockId: null, eventAnchorId: anchorId }
}
