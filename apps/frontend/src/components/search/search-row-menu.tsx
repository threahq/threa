import { useCallback, useEffect, useRef, useState } from "react"
import { Link } from "react-router-dom"
import { toast } from "sonner"
import {
  OpenInAppIcon,
  SavedIcon,
  BookmarkCheck,
  Check,
  OverflowIcon,
  EyeOff,
  ChannelIcon,
  Link2,
  ListFilter,
  type LucideIcon,
} from "@/components/icons"
import type { SearchRefinement } from "@threahq/types"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Drawer, DrawerContent, DrawerTitle } from "@/components/ui/drawer"
import { useLongPress } from "@/hooks/use-long-press"
import { useSaveMessage, useSavedForMessage } from "@/hooks/use-saved"
import { useTouchCapable } from "@/hooks/use-touch-capable"
import { cn } from "@/lib/utils"
import { surfaceVariants } from "@/components/ui/surface"

const COPIED_FEEDBACK_MS = 1500
const SYNTHETIC_CLICK_SUPPRESS_MS = 700

export interface SearchRowMenuTarget {
  workspaceId: string
  title: string
  openHref: string
  openLabel: string
  streamId: string
  streamLabel: string
  messageId: string | null
  conversationId: string | null
  onRefine?: (refine: SearchRefinement) => void
}

interface RowMenuItem {
  id: string
  label: string
  icon: LucideIcon
  href?: string
  onSelect?: () => void
  keepOpen?: boolean
  separatorBefore?: boolean
  disabled?: boolean
}

export interface SearchRowMenuState {
  menuOpen: boolean
  setMenuOpen: (open: boolean) => void
  drawerOpen: boolean
  setDrawerOpen: (open: boolean) => void
  rowHandlers: {
    onContextMenu: (event: React.MouseEvent) => void
    onClickCapture: (event: React.MouseEvent) => void
    onTouchStart?: (event: React.TouchEvent) => void
    onTouchMove?: (event: React.TouchEvent) => void
    onTouchEnd?: () => void
    onTouchCancel?: () => void
  }
}

export function useSearchRowMenu(): SearchRowMenuState {
  const touchCapable = useTouchCapable()
  const [menuOpen, setMenuOpen] = useState(false)
  const [drawerOpen, setDrawerOpen] = useState(false)

  const suppressClicksUntilRef = useRef(0)
  const openDrawer = useCallback(() => {
    suppressClicksUntilRef.current = Date.now() + SYNTHETIC_CLICK_SUPPRESS_MS
    setDrawerOpen(true)
  }, [])
  const longPress = useLongPress({ onLongPress: openDrawer, enabled: touchCapable })

  const onClickCapture = useCallback((event: React.MouseEvent) => {
    if (Date.now() >= suppressClicksUntilRef.current) return
    event.preventDefault()
    event.stopPropagation()
  }, [])

  const openOnMouseUpRef = useRef<(() => void) | null>(null)
  useEffect(
    () => () => {
      if (openOnMouseUpRef.current) window.removeEventListener("mouseup", openOnMouseUpRef.current)
    },
    []
  )
  const onContextMenu = useCallback(
    (event: React.MouseEvent) => {
      if (touchCapable) {
        longPress.handlers.onContextMenu(event)
        return
      }
      event.preventDefault()
      if (event.buttons === 0) {
        setMenuOpen(true)
        return
      }
      if (openOnMouseUpRef.current) return
      const open = () => {
        openOnMouseUpRef.current = null
        setMenuOpen(true)
      }
      openOnMouseUpRef.current = open
      window.addEventListener("mouseup", open, { once: true })
    },
    [touchCapable, longPress.handlers]
  )

  return {
    menuOpen,
    setMenuOpen,
    drawerOpen,
    setDrawerOpen,
    rowHandlers: {
      onContextMenu,
      onClickCapture,
      ...(touchCapable
        ? {
            onTouchStart: longPress.handlers.onTouchStart,
            onTouchMove: longPress.handlers.onTouchMove,
            onTouchEnd: longPress.handlers.onTouchEnd,
            onTouchCancel: longPress.handlers.onTouchCancel,
          }
        : {}),
    },
  }
}

export function SearchRowMenu({
  target,
  state,
  className,
}: {
  target: SearchRowMenuTarget
  state: SearchRowMenuState
  className?: string
}) {
  const touchCapable = useTouchCapable()

  return (
    <>
      <div className={cn("reveal-actions-hover-only absolute z-10", className)}>
        <DropdownMenu open={state.menuOpen} onOpenChange={state.setMenuOpen}>
          <DropdownMenuTrigger asChild>
            <Button
              variant="outline"
              size="icon-xs"
              aria-label="Row actions"
              className="shrink-0 bg-card text-muted-foreground shadow-sm hover:border-primary/30"
            >
              <OverflowIcon className="h-3.5 w-3.5" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="min-w-[200px]" onCloseAutoFocus={(e) => e.preventDefault()}>
            <RowMenuDropdownItems target={target} onClose={() => state.setMenuOpen(false)} />
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      {touchCapable && (
        <Drawer open={state.drawerOpen} onOpenChange={state.setDrawerOpen}>
          <DrawerContent className="max-h-[85dvh]">
            <DrawerTitle className="sr-only">Row actions</DrawerTitle>
            <div className="px-4 pb-2 pt-1">
              <p
                className={cn(
                  surfaceVariants({ kind: "sunken" }),
                  "truncate px-3.5 py-2.5 text-[13px] font-medium text-muted-foreground"
                )}
              >
                {target.title}
              </p>
            </div>
            <div
              data-vaul-no-drag
              className="min-h-0 flex-1 overflow-y-auto px-2 pb-[max(12px,env(safe-area-inset-bottom))]"
            >
              <RowMenuDrawerItems target={target} onClose={() => state.setDrawerOpen(false)} />
            </div>
          </DrawerContent>
        </Drawer>
      )}
    </>
  )
}

function RowMenuDropdownItems({ target, onClose }: { target: SearchRowMenuTarget; onClose: () => void }) {
  const items = useRowMenuItems(target)

  return (
    <>
      {items.map((item) => (
        <div key={item.id} className="contents">
          {item.separatorBefore && <DropdownMenuSeparator />}
          {item.href ? (
            <DropdownMenuItem asChild>
              <Link to={item.href} onClick={onClose}>
                <item.icon className="h-4 w-4" />
                {item.label}
              </Link>
            </DropdownMenuItem>
          ) : (
            <DropdownMenuItem
              disabled={item.disabled}
              onSelect={(event) => {
                if (item.keepOpen) event.preventDefault()
                item.onSelect?.()
              }}
            >
              <item.icon className="h-4 w-4" />
              {item.label}
            </DropdownMenuItem>
          )}
        </div>
      ))}
    </>
  )
}

const DRAWER_ITEM_CLASS =
  "flex w-full items-center gap-3 rounded-control px-3 py-3 text-left text-[15px] text-foreground transition-colors active:bg-muted disabled:opacity-50"

function RowMenuDrawerItems({ target, onClose }: { target: SearchRowMenuTarget; onClose: () => void }) {
  const items = useRowMenuItems(target)

  return (
    <div className="flex flex-col">
      {items.map((item) =>
        item.href ? (
          <Link key={item.id} to={item.href} onClick={onClose} className={DRAWER_ITEM_CLASS}>
            <item.icon className="h-4 w-4 shrink-0 text-muted-foreground" />
            {item.label}
          </Link>
        ) : (
          <button
            key={item.id}
            type="button"
            disabled={item.disabled}
            className={DRAWER_ITEM_CLASS}
            onClick={() => {
              item.onSelect?.()
              if (!item.keepOpen) onClose()
            }}
          >
            <item.icon className="h-4 w-4 shrink-0 text-muted-foreground" />
            {item.label}
          </button>
        )
      )}
    </div>
  )
}

function useRowMenuItems(target: SearchRowMenuTarget): RowMenuItem[] {
  const { workspaceId, openHref, messageId, conversationId, onRefine } = target
  const [copied, setCopied] = useState(false)
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(
    () => () => {
      if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current)
    },
    []
  )

  const saved = useSavedForMessage(workspaceId, messageId)
  const saveMessage = useSaveMessage(workspaceId)

  const copyLink = () => {
    void navigator.clipboard.writeText(`${window.location.origin}${openHref}`).then(
      () => {
        setCopied(true)
        if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current)
        copiedTimerRef.current = setTimeout(() => setCopied(false), COPIED_FEEDBACK_MS)
      },
      () => toast.error("Failed to copy link")
    )
  }

  const items: RowMenuItem[] = [{ id: "open", label: target.openLabel, icon: OpenInAppIcon, href: openHref }]

  const streamHref = `/w/${workspaceId}/s/${target.streamId}`
  if (streamHref !== openHref) {
    items.push({ id: "stream", label: `Show in ${target.streamLabel}`, icon: ChannelIcon, href: streamHref })
  }
  items.push({ id: "copy", label: "Copy link", icon: copied ? Check : Link2, onSelect: copyLink, keepOpen: true })

  const actions: RowMenuItem[] = []
  if (messageId) {
    actions.push({
      id: "save",
      label: saved ? "Saved" : "Save for later",
      icon: saved ? BookmarkCheck : SavedIcon,
      disabled: Boolean(saved),
      onSelect: () =>
        saveMessage.mutate(
          { messageId, ...(conversationId ? { conversationId } : {}) },
          { onError: () => toast.error("Could not save message") }
        ),
    })
  }
  if (conversationId && onRefine) {
    actions.push(
      {
        id: "more",
        label: "More like this",
        icon: ListFilter,
        onSelect: () => onRefine({ kind: "more", conversationId }),
      },
      { id: "drop", label: "Drop", icon: EyeOff, onSelect: () => onRefine({ kind: "drop", conversationId }) }
    )
  }
  if (actions[0]) actions[0].separatorBefore = true

  return [...items, ...actions]
}
