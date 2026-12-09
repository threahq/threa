import { createConversationPanelId } from "@/contexts"

export function conversationPanelHref(
  workspaceId: string,
  conversationId: string,
  anchorStreamId: string | null,
  stashDraftId?: string
): string {
  const panelParam = `panel=${createConversationPanelId(conversationId)}`
  const base = anchorStreamId
    ? `/w/${workspaceId}/s/${anchorStreamId}?${panelParam}`
    : `/w/${workspaceId}/board?${panelParam}`
  return stashDraftId ? `${base}&stash=${encodeURIComponent(stashDraftId)}` : base
}
