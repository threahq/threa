import { useMemo, useRef, type ReactNode } from "react"
import { Quote, ChevronDown, ChevronUp, Lock } from "lucide-react"
import { Link, useParams } from "react-router-dom"
import { DEFAULT_BLOCKQUOTE_COLLAPSE_THRESHOLD, type AuthorType } from "@threahq/types"
import { useActors } from "@/hooks"
import { useUnsharedReference } from "@/hooks/use-unshared-references"
import { UnsharedReferencePrompt } from "@/components/shared-messages/unshared-reference-prompt"
import { useUserProfile } from "@/components/user-profile"
import { PersonaAvatar } from "@/components/persona-avatar"
import { Avatar, AvatarImage, AvatarFallback } from "@/components/ui/avatar"
import { AvatarFallbackText } from "@/components/workspace-emoji"
import { SettingsGearLink } from "@/components/in-context-settings/settings-gear-link"
import { cn } from "@/lib/utils"
import { usePreferencesOptional } from "@/contexts/preferences-context"
import { useBlockCollapse } from "./use-block-collapse"
import { useMeasuredLineCount } from "./use-measured-line-count"
import {
  InsideCollapsibleBlockProvider,
  QuoteNestingDepthProvider,
  useMarkdownBlockContext,
  useQuoteNestingDepth,
} from "./markdown-block-context"
import { extractBlockText } from "./extract-block-text"

interface QuoteReplyBlockProps {
  authorName: string
  authorId: string
  actorType: string
  streamId: string
  messageId: string
  children: ReactNode
}

/**
 * Clicking the quoted text navigates to the source message; the chevron
 * toggles a summary / full-quote view. INV-40: the outer wrapper is a plain
 * container so author and toggle buttons aren't nested inside the Link.
 */
export function QuoteReplyBlock({
  authorName,
  authorId,
  actorType,
  streamId,
  messageId,
  children,
}: QuoteReplyBlockProps) {
  const { workspaceId } = useParams<{ workspaceId: string }>()

  // Depth 0 is the outermost quote in a message and keeps the full card. Nested
  // quotes render as a compact left-rail so box chrome and padding don't
  // compound into an unreadable staircase on mobile.
  const depth = useQuoteNestingDepth()
  const isRail = depth > 0
  const carryingMessageId = useMarkdownBlockContext()?.messageId
  const unsharedFlavor = useUnsharedReference(workspaceId, isRail ? null : carryingMessageId, messageId)

  const quotedText = useMemo(() => extractBlockText(children), [children])

  const preferencesContext = usePreferencesOptional()
  const threshold =
    preferencesContext?.preferences?.blockquoteCollapseThreshold ?? DEFAULT_BLOCKQUOTE_COLLAPSE_THRESHOLD
  const foldsLong = preferencesContext?.preferences?.blockquoteCollapseEnabled ?? true

  const bodyRef = useRef<HTMLDivElement | null>(null)
  const measured = useMeasuredLineCount(bodyRef, [quotedText])
  const lineCount = measured.lineCount
  // Measured by rendered line-height (handles soft wrapping) with the same
  // "more than threshold" semantic. The +0.5 keeps barely-over quotes from
  // sprouting a toggle that would only hide the half line we already show.
  const collapsible = foldsLong && lineCount !== null && lineCount > threshold + 0.5
  const displayLineCount = lineCount !== null ? Math.max(1, Math.round(lineCount)) : 0

  const { collapsed, canToggle, toggle } = useBlockCollapse({
    // Quote replies are anchored by the quoted (streamId, messageId) pair, so
    // two quote-replies to the same message in a single container collapse
    // together — which is what users expect.
    kind: "quote-reply",
    hashNamespace: `${streamId}/${messageId}`,
    content: quotedText,
    collapsible,
  })

  if (!workspaceId) return null

  const url = `/w/${workspaceId}/s/${streamId}?m=${messageId}`

  const collapseLabel = collapsed
    ? `Expand ${displayLineCount} line${displayLineCount === 1 ? "" : "s"}`
    : "Collapse quote reply"
  const collapsedMaxHeight =
    collapsed && measured.lineHeightPx !== null ? (threshold + 0.5) * measured.lineHeightPx : undefined

  const header = (
    <div className="flex items-center gap-1.5">
      <QuoteAuthor
        workspaceId={workspaceId}
        authorName={authorName}
        authorId={authorId}
        actorType={actorType as AuthorType}
      />
      {canToggle && (
        <button
          type="button"
          onClick={toggle}
          aria-expanded={!collapsed}
          aria-label={collapseLabel}
          title={collapseLabel}
          className="ml-auto flex h-4 w-4 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-primary/10 hover:text-foreground"
        >
          {collapsed ? (
            <ChevronDown className="h-3 w-3" aria-hidden="true" />
          ) : (
            <ChevronUp className="h-3 w-3" aria-hidden="true" />
          )}
        </button>
      )}
      {canToggle && <SettingsGearLink setting="quote-collapse" label="Long quote settings" />}
    </div>
  )

  const body = (
    <Link
      to={url}
      className="relative mt-0.5 block text-muted-foreground no-underline transition-colors hover:text-foreground"
    >
      <div
        ref={bodyRef}
        className={cn("[&_p]:mb-0", collapsed && "overflow-hidden")}
        style={collapsedMaxHeight !== undefined ? { maxHeight: collapsedMaxHeight } : undefined}
      >
        <QuoteNestingDepthProvider>{children}</QuoteNestingDepthProvider>
      </div>
      {collapsed && (
        <div
          aria-hidden="true"
          className={cn(
            "pointer-events-none absolute inset-x-0 bottom-0 h-6 bg-gradient-to-b from-transparent",
            // Fade into whatever sits behind: the card's muted fill, or the
            // message background for the nested rail (no fill of its own).
            isRail ? "to-background" : "to-muted/30"
          )}
        />
      )}
    </Link>
  )

  // Nested quotes drop the card and the leading Quote glyph for a thin
  // primary-accent rail (the same vocabulary as a plain blockquote), so each
  // level adds ~14px of inset instead of a full bordered box.
  if (isRail) {
    return (
      <InsideCollapsibleBlockProvider active={canToggle}>
        <div className="my-1.5 min-w-0 border-l-2 border-primary/40 pl-3 text-sm">
          {header}
          {body}
        </div>
      </InsideCollapsibleBlockProvider>
    )
  }

  return (
    <InsideCollapsibleBlockProvider active={canToggle}>
      <div className="my-2">
        <div className="flex items-start gap-2 rounded-md border border-border/50 bg-muted/30 px-3 py-2 text-sm">
          <Quote className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
          <div className="min-w-0 flex-1">
            {header}
            {body}
          </div>
        </div>
        {unsharedFlavor && carryingMessageId && (
          <UnsharedReferencePrompt
            workspaceId={workspaceId}
            messageId={carryingMessageId}
            flavor={unsharedFlavor}
            className="mt-1.5"
          />
        )}
      </div>
    </InsideCollapsibleBlockProvider>
  )
}

/** A quote the author couldn't read when it sent: the message carries no author or content to show. */
export function PrivateQuoteBlock() {
  return (
    <div className="my-2 flex items-center gap-2 rounded-md border border-border/50 bg-muted/30 px-3 py-2 text-sm">
      <Lock className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      <span className="text-xs font-medium text-muted-foreground">Private quote</span>
    </div>
  )
}

function QuoteAuthor({
  workspaceId,
  authorName,
  authorId,
  actorType,
}: {
  workspaceId: string
  authorName: string
  authorId: string
  actorType: AuthorType
}) {
  const { getActorAvatar } = useActors(workspaceId)
  const { openUserProfile, openBotProfile } = useUserProfile()
  const { fallback, slug, avatarUrl } = getActorAvatar(authorId || null, actorType)
  const isPersona = actorType === "persona"
  const isBot = actorType === "bot"
  const isSystem = actorType === "system"
  const isUser = actorType === "user"

  const handleAuthorClick = () => {
    if (isUser && authorId) openUserProfile(authorId)
    else if (isBot && authorId) openBotProfile(authorId)
  }

  let avatar = null
  if (authorId && isPersona) {
    avatar = <PersonaAvatar slug={slug} fallback={fallback} size="sm" className="h-4 w-4 text-[8px]" />
  } else if (authorId) {
    avatar = (
      <Avatar className="h-4 w-4 rounded-[4px] shrink-0">
        {avatarUrl && <AvatarImage src={avatarUrl} alt={authorName} />}
        <AvatarFallback
          className={cn(
            "text-[8px]",
            isSystem && "bg-blue-500/10 text-blue-500",
            isBot && "bg-emerald-500/10 text-emerald-600",
            !isSystem && !isBot && "bg-muted text-foreground"
          )}
        >
          <AvatarFallbackText>{fallback}</AvatarFallbackText>
        </AvatarFallback>
      </Avatar>
    )
  }

  return (
    <span className="inline-flex items-center gap-1.5">
      {avatar}
      <button
        type="button"
        onClick={handleAuthorClick}
        className={cn(
          "text-xs font-medium",
          (isUser || isBot) && authorId
            ? "text-muted-foreground hover:underline"
            : "text-muted-foreground cursor-default",
          isPersona && "text-primary",
          isBot && "text-emerald-600",
          isSystem && "text-blue-500"
        )}
      >
        {authorName}
      </button>
    </span>
  )
}
