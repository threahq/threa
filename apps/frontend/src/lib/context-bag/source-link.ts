import { createConversationPanelId } from "@/contexts/panel-context"
import { readablePanelParam } from "@/lib/panel-tabs"

export function buildContextRefSourceHref(args: {
  workspaceId: string
  sourceStreamId: string
  conversationId?: string | null
  originMessageId?: string | null
}): string {
  if (args.conversationId) {
    const params = new URLSearchParams({ panel: createConversationPanelId(args.conversationId) })
    if (args.originMessageId) params.set("m", args.originMessageId)
    return readablePanelParam(`/w/${args.workspaceId}/board?${params.toString()}`)
  }
  const base = `/w/${args.workspaceId}/s/${args.sourceStreamId}`
  return args.originMessageId ? `${base}?m=${args.originMessageId}` : base
}
