import { cloneElement, useEffect, useRef, useState, type ReactElement } from "react"
import {
  CircleCheck,
  Eye,
  EyeOff,
  OverflowIcon,
  Link2,
  MessageSquareDashed,
  EditIcon,
  RefreshCw,
  RotateCcw,
  Split,
} from "@/components/icons"
import {
  ConversationStatuses,
  MAX_CONVERSATION_TOPIC_LENGTH,
  StreamTypes,
  isAsideHostType,
  type TitleSource,
} from "@threahq/types"
import { Button } from "@/components/ui/button"
import {
  SidebarActionDrawer,
  SidebarActionMenu,
  type SidebarActionItem,
} from "@/components/layout/sidebar/sidebar-actions"
import { Input } from "@/components/ui/input"
import {
  ResponsiveDialog,
  ResponsiveDialogBody,
  ResponsiveDialogContent,
  ResponsiveDialogFooter,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
} from "@/components/ui/responsive-dialog"
import { cn } from "@/lib/utils"
import { useIsMobileOrCoarse } from "@/hooks/use-pointer"
import { useUpdateConversation, useHideConversation, useUnhideConversation } from "@/hooks/use-conversations"
import { ConversationSplitDialog } from "./conversation-split-dialog"
import { useWorkspaceStreams } from "@/stores/workspace-store"
import { effectiveConversationTitle } from "@/lib/conversations/title"
import { useRenameStream } from "@/hooks/use-rename-stream"
import { isProtectedRegenerableTitle, useRegenerateTitle } from "@/hooks/use-regenerate-title"
import { useOpenAside } from "@/hooks/use-open-aside"
import { copyConversationLink } from "@/lib/stream-links"

interface ConversationActionsMenuProps {
  workspaceId: string
  conversationId: string
  streamId?: string
  topicSummary: string | null
  topicSummarySource?: TitleSource | null
  status: string
  isHidden?: boolean
  contextLabel?: string
  triggerClassName?: string
  trigger?: ReactElement<{ onClick?: () => void }>
  open?: boolean
  onOpenChange?: (open: boolean) => void
  leadingActions?: readonly SidebarActionItem[]
}

export function ConversationActionsMenu({
  workspaceId,
  conversationId,
  streamId,
  topicSummary,
  topicSummarySource,
  status,
  isHidden = false,
  contextLabel,
  triggerClassName,
  trigger,
  open,
  onOpenChange,
  leadingActions = [],
}: ConversationActionsMenuProps) {
  const isTouch = useIsMobileOrCoarse()
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false)
  const menuOpen = open ?? uncontrolledOpen
  const setMenuOpen = (next: boolean) => {
    if (open === undefined) setUncontrolledOpen(next)
    onOpenChange?.(next)
  }
  const [renameOpen, setRenameOpen] = useState(false)
  const [splitOpen, setSplitOpen] = useState(false)
  const update = useUpdateConversation(workspaceId)
  const streams = useWorkspaceStreams(workspaceId)
  const stream = streams.find((item) => item.id === streamId)
  const isScratchpad = stream?.type === StreamTypes.SCRATCHPAD
  const openAside = useOpenAside(workspaceId)
  const canOpenAside =
    !!streamId && isAsideHostType(stream?.type ?? "") && stream?.e2eEnabled !== true && !stream?.archivedAt
  const effectiveTitle = effectiveConversationTitle({ streamId: streamId ?? "", topicSummary }, stream)
  const hide = useHideConversation(workspaceId)
  const unhide = useUnhideConversation(workspaceId)
  const resolved = status === ConversationStatuses.RESOLVED
  const renameStream = useRenameStream(workspaceId, streamId ?? "")
  const renamesScratchpad = isScratchpad && !!streamId
  const regeneration = useRegenerateTitle(
    workspaceId,
    isScratchpad && stream
      ? { kind: "stream", stream, currentTitle: effectiveTitle ?? "" }
      : { kind: "conversation", conversationId, currentTitle: effectiveTitle ?? "", source: topicSummarySource }
  )

  const actions: SidebarActionItem[] = [...leadingActions]
  const firstOwn = actions.length
  if (!renamesScratchpad) {
    actions.push({ id: "rename", label: "Rename topic…", icon: EditIcon, onSelect: () => setRenameOpen(true) })
  } else if (renameStream.canRename) {
    actions.push({ id: "rename", label: "Rename scratchpad…", icon: EditIcon, onSelect: () => setRenameOpen(true) })
  }
  if (
    effectiveTitle &&
    isProtectedRegenerableTitle(effectiveTitle, isScratchpad ? stream?.displayNameSource : topicSummarySource) &&
    (!isScratchpad || renameStream.canRename)
  ) {
    actions.push({
      id: "regenerate",
      label: regeneration.isPending ? "Regenerating…" : "Regenerate title",
      icon: RefreshCw,
      onSelect: () => {
        if (regeneration.isPending) return
        void regeneration.regenerate().catch(() => undefined)
      },
    })
  }
  actions.push({
    id: "status",
    label: resolved ? "Reopen" : "Mark resolved",
    icon: resolved ? RotateCcw : CircleCheck,
    onSelect: () =>
      update.mutate({
        conversationId,
        status: resolved ? ConversationStatuses.ACTIVE : ConversationStatuses.RESOLVED,
      }),
  })
  actions.push({
    id: "copy-link",
    label: "Copy link",
    icon: Link2,
    onSelect: () => copyConversationLink(workspaceId, conversationId),
  })
  if (streamId && !isScratchpad) {
    actions.push({ id: "split", label: "Split with AI…", icon: Split, onSelect: () => setSplitOpen(true) })
  }
  if (canOpenAside) {
    actions.push({
      id: "aside",
      label: "Open an aside",
      icon: MessageSquareDashed,
      onSelect: () => openAside({ kind: "conversation", hostStreamId: streamId!, conversationId }).catch(() => {}),
    })
  }
  actions.push({
    id: "visibility",
    label: isHidden ? "Unhide from board" : "Hide from board",
    icon: isHidden ? Eye : EyeOff,
    separatorBefore: true,
    onSelect: () => (isHidden ? unhide.mutate(conversationId) : hide.mutate(conversationId)),
  })

  if (firstOwn > 0) actions[firstOwn] = { ...actions[firstOwn], separatorBefore: true }

  const triggerNode = trigger ?? (
    <Button
      variant="ghost"
      size="icon"
      className={cn("text-muted-foreground hover:text-foreground", triggerClassName)}
      aria-label="Conversation actions"
    >
      <OverflowIcon className="h-3.5 w-3.5" />
    </Button>
  )

  return (
    <>
      {isTouch ? (
        <>
          {cloneElement(triggerNode, {
            onClick: () => setMenuOpen(true),
            "aria-haspopup": "dialog",
            "aria-expanded": menuOpen,
          })}
          <SidebarActionDrawer
            open={menuOpen}
            onOpenChange={setMenuOpen}
            actions={actions}
            title="Conversation actions"
            description="Choose an action for this conversation."
            header={
              <div className="px-4 pt-2 pb-3">
                <p className="break-words text-base font-semibold text-foreground">
                  {effectiveTitle ?? contextLabel ?? "Conversation"}
                </p>
                <div className="mt-1.5 flex flex-wrap items-center gap-2">
                  <span className="text-xs text-muted-foreground">
                    {effectiveTitle ? contextLabel : "Conversation"}
                  </span>
                  {resolved && (
                    <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                      <CircleCheck className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
                      Resolved
                    </span>
                  )}
                </div>
              </div>
            }
          />
        </>
      ) : (
        <SidebarActionMenu
          actions={actions}
          ariaLabel="Conversation actions"
          trigger={triggerNode}
          open={menuOpen}
          onOpenChange={setMenuOpen}
        />
      )}
      <RenameConversationDialog
        open={renameOpen}
        onOpenChange={setRenameOpen}
        initialTopic={effectiveTitle ?? ""}
        title={renamesScratchpad ? "Rename scratchpad" : "Rename topic"}
        onSave={
          renamesScratchpad
            ? renameStream.rename
            : (next) => update.mutateAsync({ conversationId, topicSummary: next }).then(() => undefined)
        }
      />
      {streamId && !isScratchpad && (
        <ConversationSplitDialog
          workspaceId={workspaceId}
          streamId={streamId}
          conversationId={splitOpen ? conversationId : null}
          open={splitOpen}
          onOpenChange={setSplitOpen}
        />
      )}
    </>
  )
}

interface RenameConversationDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  initialTopic: string
  onSave: (topic: string) => Promise<void>
  title: string
}

function RenameConversationDialog({ open, onOpenChange, initialTopic, onSave, title }: RenameConversationDialogProps) {
  const [value, setValue] = useState(initialTopic)
  const [isSaving, setIsSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const wasOpen = useRef(false)
  useEffect(() => {
    if (open && !wasOpen.current) setValue(initialTopic)
    wasOpen.current = open
  }, [open, initialTopic])

  const trimmed = value.trim()
  const canSave = trimmed.length > 0 && trimmed !== initialTopic.trim()

  const save = async () => {
    if (!canSave || isSaving) return
    setIsSaving(true)
    setSaveError(null)
    try {
      await onSave(trimmed)
      onOpenChange(false)
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : "Failed to rename")
    } finally {
      setIsSaving(false)
    }
  }

  return (
    <ResponsiveDialog open={open} onOpenChange={onOpenChange}>
      <ResponsiveDialogContent>
        <ResponsiveDialogHeader>
          <ResponsiveDialogTitle>{title}</ResponsiveDialogTitle>
        </ResponsiveDialogHeader>
        <ResponsiveDialogBody>
          <Input
            autoFocus
            value={value}
            maxLength={MAX_CONVERSATION_TOPIC_LENGTH}
            onChange={(event) => setValue(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault()
                void save()
              }
            }}
            placeholder="Topic name"
          />
          {saveError && <p className="text-sm text-destructive">{saveError}</p>}
        </ResponsiveDialogBody>
        <ResponsiveDialogFooter>
          <Button size="lg" variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button size="lg" onClick={() => void save()} disabled={!canSave || isSaving}>
            {isSaving ? "Saving…" : "Save"}
          </Button>
        </ResponsiveDialogFooter>
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  )
}
