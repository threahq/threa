import { useEffect, useState, type ReactNode } from "react"
import type { Editor } from "@tiptap/react"
import {
  AtSign,
  Slash,
  Paperclip,
  Maximize2,
  Minimize2,
  CalendarClock,
  MessageSquareDashed,
  Plus,
  DraftIcon,
} from "@/components/icons"
import { Button } from "@/components/ui/button"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { EmojiText } from "@/components/workspace-emoji"
import { keepEditorFocusProps } from "@/lib/keep-editor-focus"
import { cn } from "@/lib/utils"
import type { ComposerActionSide } from "@threahq/types"
import { ComposerSettingsMenuRow } from "@/components/composer/composer-settings-link"
import { EditorToolbar } from "./editor-toolbar"
import type { RichEditorHandle } from "./rich-editor"

function handlePointerAction(action: () => void) {
  return (event: React.PointerEvent) => {
    event.preventDefault()
    action()
  }
}

function handleKeyboardClick(action: () => void) {
  return (event: React.MouseEvent) => {
    if (event.detail === 0) action()
  }
}

export interface EditorFormatFoot {
  chromeId: string
  editor: Editor | null
  linkPopoverOpen: boolean
  onLinkPopoverOpenChange: (open: boolean) => void
  sendButton: ReactNode
}

export interface EditorFootMenu {
  onAttach?: () => void
  onOpenAside?: () => void
  onSchedule?: () => void
  scheduledCount?: number
  onOpenDrafts?: () => void
  draftCount?: number
}

const MARKS_SLIDE_MS = 200

export interface EditorActionBarProps {
  editorHandle: RichEditorHandle | null
  formatFoot?: EditorFormatFoot
  footMenu?: EditorFootMenu
  disabled?: boolean
  formatOpen: boolean
  onFormatOpenChange: (open: boolean) => void
  mobileExpanded?: boolean
  onMobileExpandedChange?: (expanded: boolean) => void
  showExpand?: boolean
  showAttach?: boolean
  showMention?: boolean
  showEmoji?: boolean
  showSlashCommand?: boolean
  onAttachClick?: () => void
  showDesktopExpand?: boolean
  onDesktopExpandClick?: () => void
  trailingContent: ReactNode
  side?: ComposerActionSide
}

export function EditorActionBar({
  editorHandle,
  disabled = false,
  formatOpen,
  onFormatOpenChange,
  mobileExpanded = false,
  onMobileExpandedChange,
  showExpand = true,
  showAttach = true,
  showMention = true,
  showEmoji = true,
  showSlashCommand = false,
  onAttachClick,
  showDesktopExpand = false,
  onDesktopExpandClick,
  formatFoot,
  footMenu,
  trailingContent,
  side = "right",
}: EditorActionBarProps) {
  const folded = formatFoot !== undefined
  const [lastFormatOpen, setLastFormatOpen] = useState(formatOpen)
  const [closingMarks, setClosingMarks] = useState(false)
  if (lastFormatOpen !== formatOpen) {
    setLastFormatOpen(formatOpen)
    setClosingMarks(folded && !formatOpen)
  }
  useEffect(() => {
    if (!closingMarks) return
    const timer = setTimeout(() => setClosingMarks(false), MARKS_SLIDE_MS)
    return () => clearTimeout(timer)
  }, [closingMarks])
  if (folded) {
    const marksShown = formatOpen || closingMarks
    return (
      <div className={cn("flex items-center gap-1", side === "left" && "flex-row-reverse")}>
        <div className="min-w-0 flex-1">
          {marksShown && (
            <div
              className={cn(
                "duration-200 fill-mode-forwards",
                formatOpen
                  ? "animate-in fade-in-0 slide-in-from-right-8"
                  : "pointer-events-none animate-out fade-out-0 slide-out-to-right-8"
              )}
            >
              <EditorToolbar
                editor={formatFoot.editor}
                isVisible
                inline
                inlinePosition="foot"
                linkPopoverOpen={formatFoot.linkPopoverOpen}
                onLinkPopoverOpenChange={formatFoot.onLinkPopoverOpenChange}
                showSpecialInputControls
              />
            </div>
          )}
        </div>
        {!marksShown && (
          <FootMenu
            chromeId={formatFoot.chromeId}
            disabled={disabled}
            mobileExpanded={mobileExpanded}
            onMobileExpandedChange={showExpand ? onMobileExpandedChange : undefined}
            {...footMenu}
          />
        )}
        <div hidden={marksShown} className={marksShown ? undefined : "contents"}>
          {trailingContent}
        </div>
        <FormatToggle open={formatOpen} onOpenChange={onFormatOpenChange} disabled={disabled} large />
        {formatFoot.sendButton}
      </div>
    )
  }
  return (
    <div className={cn("flex items-center gap-1", side === "left" && "flex-row-reverse")}>
      <span className="flex-1" />

      {showExpand && onMobileExpandedChange && (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={mobileExpanded ? "Minimize editor" : "Expand editor"}
              aria-pressed={mobileExpanded}
              className="h-7 w-7 shrink-0"
              onPointerDown={handlePointerAction(() => onMobileExpandedChange(!mobileExpanded))}
              onClick={handleKeyboardClick(() => onMobileExpandedChange(!mobileExpanded))}
              disabled={disabled}
            >
              {mobileExpanded ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
            </Button>
          </TooltipTrigger>
          <TooltipContent side="top" className="text-xs">
            {mobileExpanded ? "Minimize" : "Expand"}
          </TooltipContent>
        </Tooltip>
      )}

      {showDesktopExpand && onDesktopExpandClick && (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label="Expand to fullscreen editor"
              className="h-7 w-7 shrink-0"
              onPointerDown={handlePointerAction(onDesktopExpandClick)}
              onClick={handleKeyboardClick(onDesktopExpandClick)}
              disabled={disabled}
            >
              <Maximize2 className="h-3.5 w-3.5" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="top" className="text-xs">
            Expand editor
          </TooltipContent>
        </Tooltip>
      )}

      <FormatToggle open={formatOpen} onOpenChange={onFormatOpenChange} disabled={disabled} />

      {showEmoji && (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label="Insert emoji"
              className="h-7 w-7 shrink-0"
              onPointerDown={handlePointerAction(() => editorHandle?.insertEmoji())}
              onClick={handleKeyboardClick(() => editorHandle?.insertEmoji())}
              disabled={disabled}
            >
              <span className="text-sm leading-none">
                <EmojiText>😊</EmojiText>
              </span>
            </Button>
          </TooltipTrigger>
          <TooltipContent side="top" className="text-xs">
            Emoji
          </TooltipContent>
        </Tooltip>
      )}

      {showMention && (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label="Insert mention"
              className="h-7 w-7 shrink-0"
              onPointerDown={handlePointerAction(() => editorHandle?.insertMention())}
              onClick={handleKeyboardClick(() => editorHandle?.insertMention())}
              disabled={disabled}
            >
              <AtSign className="h-4 w-4" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="top" className="text-xs">
            Mention
          </TooltipContent>
        </Tooltip>
      )}

      {showSlashCommand && (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label="Insert command"
              className="h-7 w-7 shrink-0"
              onPointerDown={handlePointerAction(() => editorHandle?.insertSlash())}
              onClick={handleKeyboardClick(() => editorHandle?.insertSlash())}
              disabled={disabled}
            >
              <Slash className="h-4 w-4" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="top" className="text-xs">
            Command
          </TooltipContent>
        </Tooltip>
      )}

      {showAttach && onAttachClick && (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label="Attach files"
              className="h-7 w-7 shrink-0"
              onClick={onAttachClick}
              disabled={disabled}
            >
              <Paperclip className="h-4 w-4" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="top" className="text-xs">
            Attach files
          </TooltipContent>
        </Tooltip>
      )}

      {trailingContent}
    </div>
  )
}

function FormatToggle({
  open,
  onOpenChange,
  disabled,
  large = false,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  disabled: boolean
  large?: boolean
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label="Formatting"
          aria-pressed={open}
          className={cn("shrink-0", large ? "h-[30px] w-9" : "h-7 w-7", open && "bg-accent text-accent-foreground")}
          onPointerDown={(e) => e.preventDefault()}
          onClick={() => onOpenChange(!open)}
          disabled={disabled}
        >
          <span className={cn("font-bold leading-none tracking-tight", large ? "text-[15px]" : "text-[13px]")}>Aa</span>
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top" className="text-xs">
        Formatting
      </TooltipContent>
    </Tooltip>
  )
}

interface FootMenuProps extends EditorFootMenu {
  chromeId: string
  disabled: boolean
  mobileExpanded: boolean
  onMobileExpandedChange?: (expanded: boolean) => void
}

function FootMenu({
  chromeId,
  disabled,
  mobileExpanded,
  onMobileExpandedChange,
  onAttach,
  onOpenAside,
  onSchedule,
  scheduledCount = 0,
  onOpenDrafts,
  draftCount = 0,
}: FootMenuProps) {
  const [open, setOpen] = useState(false)
  const row = (label: string, icon: ReactNode, action: () => void, badge?: { count: number; noun: string }) => (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      disabled={disabled}
      aria-label={badge ? `${label} (${badge.count} ${badge.noun})` : undefined}
      className="h-11 w-full justify-start gap-2 px-2 text-sm sm:h-9"
      onPointerDown={(e) => e.preventDefault()}
      onClick={() => {
        setOpen(false)
        action()
      }}
    >
      {icon}
      {label}
      {badge && <span className="ml-auto text-xs tabular-nums text-muted-foreground">{badge.count}</span>}
    </Button>
  )
  const waiting: string[] = []
  if (onOpenDrafts && draftCount > 0) waiting.push(`${draftCount} saved draft${draftCount === 1 ? "" : "s"}`)
  if (onSchedule && scheduledCount > 0) waiting.push(`${scheduledCount} scheduled`)
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label={waiting.length > 0 ? `More (${waiting.join(", ")})` : "More"}
          className={cn("relative h-7 w-7 shrink-0", open && "bg-accent text-accent-foreground")}
          onPointerDown={(e) => e.preventDefault()}
          disabled={disabled}
        >
          <Plus className="h-4 w-4" />
          {waiting.length > 0 && (
            <span
              className="absolute top-1 right-1 h-1.5 w-1.5 rounded-full bg-muted-foreground/60 pointer-events-none"
              aria-hidden
            />
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="start"
        sideOffset={8}
        collisionPadding={8}
        className="flex w-48 flex-col p-1"
        data-testid="composer-foot-menu"
        data-composer-chrome={chromeId}
        {...keepEditorFocusProps(true)}
      >
        {onAttach && row("Attach files", <Paperclip className="h-4 w-4" />, onAttach)}
        {onOpenAside && row("Open an aside", <MessageSquareDashed className="h-4 w-4" />, onOpenAside)}
        {onSchedule &&
          row(
            "Schedule",
            <CalendarClock className="h-4 w-4" />,
            onSchedule,
            scheduledCount > 0 ? { count: scheduledCount, noun: "pending" } : undefined
          )}
        {onOpenDrafts &&
          row(
            "Drafts",
            <DraftIcon className="h-4 w-4" />,
            onOpenDrafts,
            draftCount > 0 ? { count: draftCount, noun: "saved" } : undefined
          )}
        {onMobileExpandedChange &&
          row(
            mobileExpanded ? "Minimize editor" : "Expand editor",
            mobileExpanded ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />,
            () => onMobileExpandedChange(!mobileExpanded)
          )}
        <ComposerSettingsMenuRow onNavigate={() => setOpen(false)} />
      </PopoverContent>
    </Popover>
  )
}
