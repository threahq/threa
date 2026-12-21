import { type MouseEvent } from "react"
import { MessageSquare, Globe, Lock, SquareTerminal, ConversationIcon } from "@/components/icons"
import { useNavigate } from "react-router-dom"
import { resolveInternalAppPath } from "@/lib/internal-url"
import { useInAppLinkChip } from "@/hooks/use-in-app-link-chip"
import { useResolvedInAppLink } from "@/components/timeline/in-app-link-preview-card"
import { InAppLinkChip } from "./in-app-link-chip"
import { effectiveConversationTitle } from "@/lib/conversations/title"
import { useWorkspaceStreams } from "@/stores/workspace-store"

export function InAppLinkInline({
  href,
  workspaceId,
  streamId,
  messageId,
  fallbackLabel,
}: {
  href: string
  workspaceId: string
  streamId: string
  messageId: string | null
  fallbackLabel: string
}) {
  const navigate = useNavigate()
  const state = useInAppLinkChip({ workspaceId, streamId, messageId, isMessage: Boolean(messageId), url: href })

  const pendingIcon = messageId ? MessageSquare : undefined
  const icon = state.status === "pending" ? pendingIcon : state.icon
  const label = state.status === "pending" ? fallbackLabel || "Link" : state.label
  const prefix = state.status === "resolved" ? state.prefix : undefined
  const chip = <InAppLinkChip icon={icon} prefix={prefix} label={label} />

  const internalPath = resolveInternalAppPath(href)
  if (!internalPath) return chip

  const handleClick = (e: MouseEvent<HTMLAnchorElement>) => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
    e.preventDefault()
    navigate(internalPath)
  }

  return (
    <a href={href} onClick={handleClick} className="no-underline">
      {chip}
    </a>
  )
}

export function ConversationLinkInline({ href, workspaceId }: { href: string; workspaceId: string }) {
  const navigate = useNavigate()
  const { data } = useResolvedInAppLink(workspaceId, undefined, href, true)
  const streams = useWorkspaceStreams(workspaceId)

  if (data?.accessTier === "cross_workspace") {
    return <InAppLinkChip icon={Globe} label="Another workspace" />
  }
  if (data?.accessTier === "private") {
    return <InAppLinkChip icon={Lock} label="Private conversation" />
  }

  const label =
    data?.kind === "conversation"
      ? effectiveConversationTitle(
          { streamId: data.streamId ?? "", topicSummary: data.topicSummary ?? null },
          streams.find((stream) => stream.id === data.streamId)
        ) || "Conversation"
      : "Conversation"
  const chip = <InAppLinkChip icon={ConversationIcon} label={label} />

  const internalPath = resolveInternalAppPath(href)
  if (!internalPath) return chip

  const handleClick = (e: MouseEvent<HTMLAnchorElement>) => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
    e.preventDefault()
    navigate(internalPath)
  }

  return (
    <a href={href} onClick={handleClick} className="no-underline">
      {chip}
    </a>
  )
}

export function DelegationLinkInline({ href, workspaceId }: { href: string; workspaceId: string }) {
  const navigate = useNavigate()
  const { data } = useResolvedInAppLink(workspaceId, undefined, href, true)

  if (data?.accessTier === "cross_workspace") {
    return <InAppLinkChip icon={Globe} label="Another workspace" />
  }
  if (data?.accessTier === "private") {
    return <InAppLinkChip icon={Lock} label="Private delegation" />
  }

  const label = (data?.kind === "delegation" && data.title) || "Delegation"
  const chip = <InAppLinkChip icon={SquareTerminal} label={label} />

  let internalPath = resolveInternalAppPath(href)
  if (data?.kind === "delegation" && data.streamId) {
    const base = `/w/${workspaceId}/s/${data.streamId}`
    internalPath = data.createdEventId ? `${base}?m=${data.createdEventId}` : base
  }
  if (!internalPath) return chip

  const handleClick = (e: MouseEvent<HTMLAnchorElement>) => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
    e.preventDefault()
    navigate(internalPath)
  }

  return (
    <a href={href} onClick={handleClick} className="no-underline">
      {chip}
    </a>
  )
}
