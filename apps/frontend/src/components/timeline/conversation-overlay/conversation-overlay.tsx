import { useCallback, useMemo, useState, type ReactNode } from "react"
import { Check, ChevronUp, Layers, Loader2, Plus, Sparkles, X } from "lucide-react"
import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { ConversationSplitDialog } from "@/components/conversations/conversation-split-dialog"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Drawer, DrawerContent, DrawerTitle } from "@/components/ui/drawer"
import { useIsMobile } from "@/hooks/use-mobile"
import type { ConversationWithStaleness } from "@threahq/types"
import {
  conversationColor,
  sortConversationsByTemporalProximity,
  type ConversationOverlayContext,
  type ConversationRowAnnotation,
} from "./model"
import { ConversationOverlayRowProvider } from "./row-context"
import { useWorkspaceStreams } from "@/stores/workspace-store"
import { effectiveConversationTitle } from "@/lib/conversations/title"

export function ConversationOverlayPanel({
  overlay,
  workspaceId,
  streamId,
  inViewConversations,
  onClose,
  topBarOpen = false,
}: {
  overlay: ConversationOverlayContext
  workspaceId: string
  streamId: string
  inViewConversations: ConversationWithStaleness[]
  onClose: () => void
  topBarOpen?: boolean
}) {
  const isMobile = useIsMobile()
  const streams = useWorkspaceStreams(workspaceId)
  const titleFor = (conversation: ConversationWithStaleness) =>
    effectiveConversationTitle(
      conversation,
      streams.find((stream) => stream.id === conversation.streamId)
    )
  const [userCollapsed, setUserCollapsed] = useState<boolean | null>(null)
  const collapsed = userCollapsed ?? isMobile
  const [splitConversationId, setSplitConversationId] = useState<string | null>(null)
  const { model, focusedConversationId, onToggleFocus } = overlay

  return (
    <div
      data-testid="conversation-overlay-panel"
      className={cn("absolute right-2 z-20 flex justify-end", !isMobile && (topBarOpen ? "top-14" : "top-2"))}
      style={isMobile ? { bottom: "calc(var(--composer-height, 0px) + 2.5rem)" } : undefined}
    >
      {collapsed ? (
        <button
          type="button"
          aria-label="Show conversations in view"
          onClick={() => setUserCollapsed(false)}
          className="flex items-center gap-1.5 rounded-full border border-border/60 bg-background/95 px-2.5 py-1.5 shadow-md backdrop-blur-sm transition-colors hover:bg-accent"
        >
          <Layers className="h-3.5 w-3.5 text-muted-foreground" aria-hidden />
          {inViewConversations.slice(0, 6).map((conversation) => (
            <span
              key={conversation.id}
              aria-hidden
              className="h-2 w-2 rounded-full"
              style={{ backgroundColor: conversationColor(model.colorIndexById.get(conversation.id) ?? 0) }}
            />
          ))}
        </button>
      ) : (
        <div className="w-64 max-w-[calc(100vw-1rem)] overflow-hidden rounded-lg border border-border/60 bg-popover/95 shadow-lg backdrop-blur-sm">
          <div className="flex items-center gap-0.5 border-b border-border/40 py-1 pl-3 pr-1">
            <span className="flex-1 truncate text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
              Conversations in view
            </span>
            <Button
              variant="ghost"
              size="icon"
              className="h-6 w-6 shrink-0 rounded-full"
              onClick={() => setUserCollapsed(true)}
              aria-label="Collapse conversations panel"
            >
              <ChevronUp className="h-3.5 w-3.5" />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              className="h-6 w-6 shrink-0 rounded-full"
              onClick={onClose}
              aria-label="Hide conversation overlay"
            >
              <X className="h-3.5 w-3.5" />
            </Button>
          </div>
          <div className="max-h-64 overflow-y-auto p-1 scrollbar-thin">
            {inViewConversations.length === 0 ? (
              <p className="px-2 py-1.5 text-xs text-muted-foreground">
                {model.conversations.length === 0 ? "No conversations detected yet" : "No conversations in view"}
              </p>
            ) : (
              inViewConversations.map((conversation) => {
                const colorIndex = model.colorIndexById.get(conversation.id) ?? 0
                const isFocused = focusedConversationId === conversation.id
                return (
                  <div
                    key={conversation.id}
                    className={cn(
                      "group/row flex w-full items-center rounded-md pr-1 transition-colors hover:bg-accent",
                      focusedConversationId != null && !isFocused && "opacity-50"
                    )}
                    style={isFocused ? { backgroundColor: conversationColor(colorIndex, 0.12) } : undefined}
                  >
                    <button
                      type="button"
                      onClick={() => onToggleFocus(conversation.id)}
                      aria-pressed={isFocused}
                      title={titleFor(conversation) ?? undefined}
                      className={cn(
                        "flex min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs",
                        isFocused && "font-medium"
                      )}
                    >
                      <span
                        aria-hidden
                        className="h-2 w-2 shrink-0 rounded-full"
                        style={{ backgroundColor: conversationColor(colorIndex) }}
                      />
                      <span className="min-w-0 flex-1 truncate">
                        {titleFor(conversation) || "Untitled conversation"}
                      </span>
                      <span className="shrink-0 tabular-nums text-muted-foreground">
                        {conversation.messageIds.length}
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setSplitConversationId(conversation.id)}
                      title="Split with AI"
                      aria-label="Split this conversation with AI"
                      className={cn(
                        "ml-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-opacity hover:bg-background hover:text-foreground focus-visible:opacity-100",
                        isMobile ? "opacity-100" : "opacity-0 group-hover/row:opacity-100"
                      )}
                    >
                      <Sparkles className="h-3.5 w-3.5" aria-hidden />
                    </button>
                  </div>
                )
              })
            )}
          </div>
        </div>
      )}
      <ConversationSplitDialog
        workspaceId={workspaceId}
        streamId={streamId}
        conversationId={splitConversationId}
        open={splitConversationId !== null}
        onOpenChange={(open) => {
          if (!open) setSplitConversationId(null)
        }}
      />
    </div>
  )
}

function RowTint({ colorIndex }: { colorIndex: number | null }) {
  if (colorIndex == null) return null
  return (
    <div
      aria-hidden
      className="pointer-events-none absolute inset-0"
      style={{
        backgroundColor: conversationColor(colorIndex, 0.045),
        boxShadow: `inset 3px 0 0 ${conversationColor(colorIndex, 0.7)}`,
      }}
    />
  )
}

export function ConversationOverlayRow({
  overlay,
  annotation,
  messageId,
  messageCreatedAt,
  workspaceId = "",
  selectionActive = false,
  children,
}: {
  overlay: ConversationOverlayContext
  annotation: ConversationRowAnnotation
  messageId: string
  messageCreatedAt: string
  workspaceId?: string
  selectionActive?: boolean
  children: ReactNode
}) {
  const { model, focusedConversationId, onReassignMessage, pendingMessageIds, observeRow } = overlay
  const streams = useWorkspaceStreams(workspaceId)
  const titleFor = (item: ConversationWithStaleness) =>
    effectiveConversationTitle(
      item,
      streams.find((stream) => stream.id === item.streamId)
    )
  const conversation = annotation.conversationId ? model.conversationsById.get(annotation.conversationId) : undefined
  const conversationId = conversation?.id ?? null
  const colorIndex = conversation ? (model.colorIndexById.get(conversation.id) ?? 0) : null
  const isDimmed = focusedConversationId != null && annotation.conversationId !== focusedConversationId
  const isPending = pendingMessageIds.has(messageId)
  const [correctionMenuOpen, setCorrectionMenuOpen] = useState(false)
  const conversationCandidates = useMemo(
    () =>
      correctionMenuOpen
        ? sortConversationsByTemporalProximity(model.conversations, messageCreatedAt)
        : model.conversations,
    [correctionMenuOpen, model.conversations, messageCreatedAt]
  )

  const registerRow = useCallback(
    (element: HTMLElement | null) => {
      if (!element || !conversationId) return
      return observeRow(element, conversationId)
    },
    [observeRow, conversationId]
  )

  return (
    <div className={cn("transition-opacity duration-200", isDimmed && "opacity-40 saturate-50")}>
      <div data-testid="conversation-overlay-row" className="group/convrow reveal-host relative" ref={registerRow}>
        <ConversationOverlayRowProvider overlay={overlay} annotation={annotation}>
          {children}
        </ConversationOverlayRowProvider>
        <RowTint colorIndex={colorIndex} />
        {annotation.blockStart && conversation && colorIndex != null && (
          <span
            data-testid="conversation-block-chip"
            title={titleFor(conversation) ?? undefined}
            className={cn(
              "pointer-events-none absolute right-4 top-1.5 z-[5]",
              "hidden max-w-[40%] items-center gap-1.5 rounded-full border px-2 py-0.5 min-[1120px]:inline-flex",
              "bg-background/85 text-[10px] font-medium leading-4 shadow-sm backdrop-blur-sm",
              "transition-opacity group-hover/convrow:opacity-0"
            )}
            style={{
              borderColor: conversationColor(colorIndex, 0.35),
              color: conversationColor(colorIndex),
            }}
          >
            <span
              aria-hidden
              className="h-1.5 w-1.5 shrink-0 rounded-full"
              style={{ backgroundColor: conversationColor(colorIndex) }}
            />
            <span className="truncate">{titleFor(conversation) || "Untitled conversation"}</span>
          </span>
        )}
        {!selectionActive && (
          <DropdownMenu open={correctionMenuOpen} onOpenChange={setCorrectionMenuOpen}>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                aria-label="Correct conversation for this message"
                title="Correct conversation"
                className={cn(
                  "reveal-actions absolute left-1 top-1/2 z-10 hidden h-5 w-5 -translate-y-1/2 items-center justify-center rounded-full",
                  "border border-border/60 bg-popover shadow-sm sm:flex",
                  isPending && "opacity-100"
                )}
              >
                {isPending ? (
                  <Loader2 className="h-3 w-3 animate-spin text-muted-foreground" />
                ) : (
                  <span
                    aria-hidden
                    className="h-2 w-2 rounded-full"
                    style={{
                      backgroundColor:
                        colorIndex != null ? conversationColor(colorIndex) : "hsl(var(--muted-foreground) / 0.5)",
                    }}
                  />
                )}
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" side="right" className="w-64">
              <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">
                This message belongs to…
              </DropdownMenuLabel>
              {conversationCandidates.map((candidate) => {
                const isCurrent = candidate.id === annotation.conversationId
                const candidateColorIndex = model.colorIndexById.get(candidate.id) ?? 0
                return (
                  <DropdownMenuItem
                    key={candidate.id}
                    disabled={isCurrent || isPending}
                    onSelect={() => onReassignMessage(messageId, candidate.id)}
                    className="gap-2"
                  >
                    <span
                      aria-hidden
                      className="h-2 w-2 shrink-0 rounded-full"
                      style={{ backgroundColor: conversationColor(candidateColorIndex) }}
                    />
                    <span className="flex-1 truncate">{titleFor(candidate) || "Untitled conversation"}</span>
                    <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                      {candidate.messageIds.length}
                    </span>
                    {isCurrent && <Check className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />}
                  </DropdownMenuItem>
                )
              })}
              <DropdownMenuSeparator />
              <DropdownMenuItem
                disabled={isPending}
                onSelect={() => onReassignMessage(messageId, null)}
                className="gap-2"
              >
                <Plus className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                <span className="flex-1 truncate">New conversation</span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
    </div>
  )
}

export function ConversationPickerDrawer({
  open,
  onOpenChange,
  overlay,
  annotation,
  messageId,
  messageCreatedAt,
  workspaceId = "",
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  overlay: ConversationOverlayContext
  annotation: ConversationRowAnnotation
  messageId: string
  messageCreatedAt: string
  workspaceId?: string
}) {
  const streams = useWorkspaceStreams(workspaceId)
  const titleFor = (item: ConversationWithStaleness) =>
    effectiveConversationTitle(
      item,
      streams.find((stream) => stream.id === item.streamId)
    )
  const { model, onReassignMessage, pendingMessageIds } = overlay
  const isPending = pendingMessageIds.has(messageId)
  const conversationCandidates = useMemo(
    () => sortConversationsByTemporalProximity(model.conversations, messageCreatedAt),
    [model.conversations, messageCreatedAt]
  )
  return (
    <Drawer open={open} onOpenChange={onOpenChange}>
      <DrawerContent>
        <DrawerTitle className="px-5 pb-2 pt-1 text-sm font-semibold">This message belongs to…</DrawerTitle>
        <div className="max-h-[60dvh] overflow-y-auto px-2 pb-[max(12px,env(safe-area-inset-bottom))]">
          {conversationCandidates.map((candidate) => {
            const isCurrent = candidate.id === annotation.conversationId
            const colorIndex = model.colorIndexById.get(candidate.id) ?? 0
            return (
              <button
                key={candidate.id}
                type="button"
                disabled={isCurrent || isPending}
                onClick={() => {
                  if (isCurrent || isPending) return
                  onOpenChange(false)
                  onReassignMessage(messageId, candidate.id)
                }}
                className={cn(
                  "flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left text-sm transition-colors",
                  isCurrent || isPending ? "opacity-60" : "active:bg-muted/80"
                )}
              >
                <span
                  aria-hidden
                  className="h-2.5 w-2.5 shrink-0 rounded-full"
                  style={{ backgroundColor: conversationColor(colorIndex) }}
                />
                <span className="min-w-0 flex-1 truncate">{titleFor(candidate) || "Untitled conversation"}</span>
                <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                  {candidate.messageIds.length}
                </span>
                {isCurrent && <Check className="h-4 w-4 shrink-0 text-muted-foreground" />}
              </button>
            )
          })}
          <button
            type="button"
            disabled={isPending}
            onClick={() => {
              if (isPending) return
              onOpenChange(false)
              onReassignMessage(messageId, null)
            }}
            className={cn(
              "mt-1 flex w-full items-center gap-3 rounded-lg border-t border-border/60 px-3 py-2.5 text-left text-sm transition-colors",
              isPending ? "opacity-60" : "active:bg-muted/80"
            )}
          >
            <Plus className="h-4 w-4 shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1 truncate">New conversation</span>
          </button>
        </div>
      </DrawerContent>
    </Drawer>
  )
}
