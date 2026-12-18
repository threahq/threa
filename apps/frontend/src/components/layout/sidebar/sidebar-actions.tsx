import {
  useEffect,
  useRef,
  useState,
  type ComponentProps,
  type ComponentType,
  type MouseEvent,
  type ReactNode,
  type RefObject,
} from "react"
import { Check, ChevronDown, Compass, MessagesSquare, MoreHorizontal } from "lucide-react"
import { Link } from "react-router-dom"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Drawer, DrawerContent, DrawerDescription, DrawerTitle } from "@/components/ui/drawer"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { LazyDropdownMenu } from "@/components/ui/lazy-overlay"
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu"
import { RelativeTime } from "@/components/relative-time"
import { Separator } from "@/components/ui/separator"
import { useOptionalSidebarControls } from "@/contexts"
import { groupVisibleActions } from "@/components/actions/action-model"
import { cn } from "@/lib/utils"
import { EmojiText, SlotEmoji } from "@/components/workspace-emoji"
import { useContextMenuHoldGuard } from "@/hooks/use-context-menu-hold-guard"
import { streamThreadsHref } from "@/components/stream-directory/directory"

export interface SidebarActionItem {
  id: string
  label: string
  icon: ComponentType<{ className?: string }>
  emoji?: string | null
  description?: string | null
  href?: string
  replace?: boolean
  external?: boolean
  onSelect?: () => void | Promise<void>
  variant?: "default" | "destructive"
  separatorBefore?: boolean
  checked?: boolean
  groupId?: string
}

const BROWSE_LABELS = { all: "Browse streams", scratchpads: "Browse scratchpads" } as const

export function browseStreamsAction(
  workspaceId: string,
  onSelect: () => void,
  tab: keyof typeof BROWSE_LABELS = "all"
): SidebarActionItem {
  return {
    id: "browse-streams",
    label: BROWSE_LABELS[tab],
    icon: Compass,
    href: tab === "all" ? `/w/${workspaceId}/streams` : `/w/${workspaceId}/streams/${tab}`,
    onSelect,
  }
}

export function streamThreadsAction(workspaceId: string, streamId: string, onSelect: () => void): SidebarActionItem {
  return {
    id: "stream-threads",
    label: "Threads",
    icon: MessagesSquare,
    href: streamThreadsHref(workspaceId, streamId),
    onSelect,
  }
}

export interface SidebarActionPreview {
  authorName?: string
  content: string
  createdAt?: string
}

type SidebarMenuTrigger = ComponentProps<typeof LazyDropdownMenu>["trigger"]

interface SidebarActionMenuProps {
  actions: SidebarActionItem[]
  trigger?: SidebarMenuTrigger
  ariaLabel?: string
  align?: ComponentProps<typeof DropdownMenuContent>["align"]
  side?: ComponentProps<typeof DropdownMenuContent>["side"]
  contentClassName?: string
  header?: ReactNode
  open?: boolean
  onOpenChange?: (open: boolean) => void
}

async function runSidebarAction(action: SidebarActionItem) {
  if (!action.onSelect) return

  try {
    await action.onSelect()
  } catch (error) {
    console.error(`Sidebar action "${action.id}" failed:`, error)
    toast.error(error instanceof Error ? error.message : `Failed to complete ${action.label.toLowerCase()}`)
  }
}

function SidebarActionContent({ action, iconClassName }: { action: SidebarActionItem; iconClassName: string }) {
  const Icon = action.icon

  return (
    <>
      {action.emoji ? (
        <span
          className={cn(iconClassName, "inline-flex items-center justify-center text-base leading-none")}
          aria-hidden
        >
          <SlotEmoji emoji={action.emoji} />
        </span>
      ) : (
        <Icon className={iconClassName} />
      )}
      {action.description ? (
        <span className="flex min-w-0 flex-col">
          <span className="truncate">{action.label}</span>
          <span className="truncate text-xs font-normal text-muted-foreground">{action.description}</span>
        </span>
      ) : (
        <span>{action.label}</span>
      )}
      {action.checked && <Check className="ml-auto h-3.5 w-3.5 shrink-0 text-muted-foreground" />}
    </>
  )
}

function SidebarActionMenuEntry({ action }: { action: SidebarActionItem }) {
  return (
    <div>
      {action.separatorBefore && <DropdownMenuSeparator />}
      <SidebarActionMenuRow action={action} />
    </div>
  )
}

function SidebarActionMenuRow({
  action,
  className,
  onSelected,
}: {
  action: SidebarActionItem
  className?: string
  onSelected?: () => void
}) {
  const isDestructive = action.variant === "destructive"
  const content = <SidebarActionContent action={action} iconClassName="mr-2 h-4 w-4" />
  const itemClassName = cn(isDestructive && "text-destructive focus:text-destructive", className)
  const checkedProps =
    action.checked === undefined ? {} : { role: "menuitemradio" as const, "aria-checked": action.checked }
  const run = () => {
    onSelected?.()
    void runSidebarAction(action)
  }

  let item: ReactNode
  if (action.href && action.external) {
    item = (
      <DropdownMenuItem asChild className={itemClassName} {...checkedProps}>
        <a href={action.href} target="_blank" rel="noreferrer" onClick={run}>
          {content}
        </a>
      </DropdownMenuItem>
    )
  } else if (action.href) {
    item = (
      <DropdownMenuItem asChild className={itemClassName} {...checkedProps}>
        <Link to={action.href} replace={action.replace} onClick={run}>
          {content}
        </Link>
      </DropdownMenuItem>
    )
  } else {
    item = (
      <DropdownMenuItem className={itemClassName} onSelect={run} {...checkedProps}>
        {content}
      </DropdownMenuItem>
    )
  }

  return item
}

function SidebarActionMenuGroup({ members }: { members: SidebarActionItem[] }) {
  const [primary, ...rest] = members
  return (
    <div>
      {primary.separatorBefore && <DropdownMenuSeparator />}
      <div className="flex items-stretch">
        <div className="min-w-0 flex-1">
          <SidebarActionMenuRow action={primary} className="rounded-r-none" />
        </div>
        <DropdownMenuSub>
          <DropdownMenuSubTrigger
            className="cursor-pointer rounded-l-none border-l border-border/50 px-2 text-muted-foreground [&>svg]:rotate-90"
            aria-label={`${primary.label} options`}
          />
          <DropdownMenuSubContent sideOffset={4} alignOffset={-4}>
            {rest.map((member) => (
              <SidebarActionMenuRow key={member.id} action={member} />
            ))}
          </DropdownMenuSubContent>
        </DropdownMenuSub>
      </div>
    </div>
  )
}

function useSidebarMenu(open: boolean, close: () => void) {
  const registerOpenMenu = useOptionalSidebarControls()?.registerOpenMenu
  const closeRef = useRef(close)
  closeRef.current = close
  useEffect(() => {
    if (!open || !registerOpenMenu) return
    return registerOpenMenu(() => closeRef.current())
  }, [open, registerOpenMenu])
}

interface SidebarDropdownMenuProps {
  open?: boolean
  onOpenChange?: (open: boolean) => void
  trigger: SidebarMenuTrigger
  children: ReactNode
}

export function SidebarDropdownMenu({ open, onOpenChange, trigger, children }: SidebarDropdownMenuProps) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false)
  const isOpen = open ?? uncontrolledOpen
  const handleOpenChange = (next: boolean) => {
    setUncontrolledOpen(next)
    onOpenChange?.(next)
  }
  useSidebarMenu(isOpen, () => handleOpenChange(false))

  return (
    <LazyDropdownMenu trigger={trigger} open={isOpen} onOpenChange={handleOpenChange}>
      {children}
    </LazyDropdownMenu>
  )
}

export function SidebarActionMenu({
  actions,
  trigger,
  ariaLabel = "Sidebar actions",
  align = "end",
  side,
  contentClassName,
  header,
  open,
  onOpenChange,
}: SidebarActionMenuProps) {
  if (actions.length === 0 && !header) return null

  const defaultTrigger = (
    <Button
      variant="ghost"
      size="icon"
      className="reveal-actions-hover-only absolute right-1 top-1 flex h-6 w-6"
      aria-label={ariaLabel}
      onClick={(e: MouseEvent<HTMLButtonElement>) => {
        e.preventDefault()
        e.stopPropagation()
      }}
    >
      <MoreHorizontal className="h-3.5 w-3.5" />
    </Button>
  )

  return (
    <SidebarDropdownMenu open={open} onOpenChange={onOpenChange} trigger={trigger ?? defaultTrigger}>
      <DropdownMenuContent
        side={side}
        align={align}
        className={cn("w-40", contentClassName)}
        onCloseAutoFocus={(event) => {
          const active = document.activeElement
          if (active && active !== document.body) event.preventDefault()
        }}
      >
        {header}
        {groupVisibleActions(actions).map((item) =>
          item.kind === "single" ? (
            <SidebarActionMenuEntry key={item.action.id} action={item.action} />
          ) : (
            <SidebarActionMenuGroup key={item.members[0].id} members={item.members} />
          )
        )}
      </DropdownMenuContent>
    </SidebarDropdownMenu>
  )
}

function SidebarActionContextMenuEntry({ action }: { action: SidebarActionItem }) {
  const isDestructive = action.variant === "destructive"
  const content = <SidebarActionContent action={action} iconClassName="mr-2 h-4 w-4" />
  const itemClassName = cn(isDestructive && "text-destructive focus:text-destructive")

  let item: ReactNode
  if (action.href && action.external) {
    item = (
      <ContextMenuItem asChild className={itemClassName}>
        <a
          href={action.href}
          target="_blank"
          rel="noreferrer"
          onClick={() => {
            void runSidebarAction(action)
          }}
        >
          {content}
        </a>
      </ContextMenuItem>
    )
  } else if (action.href) {
    item = (
      <ContextMenuItem asChild className={itemClassName}>
        <Link
          to={action.href}
          replace={action.replace}
          onClick={() => {
            void runSidebarAction(action)
          }}
        >
          {content}
        </Link>
      </ContextMenuItem>
    )
  } else {
    item = (
      <ContextMenuItem
        className={itemClassName}
        onSelect={() => {
          void runSidebarAction(action)
        }}
      >
        {content}
      </ContextMenuItem>
    )
  }

  return (
    <div>
      {action.separatorBefore && <ContextMenuSeparator />}
      {item}
    </div>
  )
}

interface SidebarActionContextMenuProps {
  actions: SidebarActionItem[]
  children: ReactNode
  disabled?: boolean
  focusRef?: RefObject<HTMLElement | null>
}

export function SidebarActionContextMenu({ actions, children, disabled, focusRef }: SidebarActionContextMenuProps) {
  const [open, setOpen] = useState(false)
  const [mountKey, setMountKey] = useState(0)
  useSidebarMenu(open, () => {
    setOpen(false)
    setMountKey((key) => key + 1)
  })
  const holdGuard = useContextMenuHoldGuard()

  if (disabled || actions.length === 0) return <>{children}</>

  return (
    <ContextMenu key={mountKey} onOpenChange={setOpen}>
      <ContextMenuTrigger asChild onContextMenu={holdGuard.onContextMenu}>
        {children}
      </ContextMenuTrigger>
      <ContextMenuContent
        className="w-40"
        onPointerUpCapture={holdGuard.onPointerUpCapture}
        onCloseAutoFocus={(event) => {
          const target = focusRef?.current
          if (!target) return
          event.preventDefault()
          target.focus()
        }}
      >
        {actions.map((action) => (
          <SidebarActionContextMenuEntry key={action.id} action={action} />
        ))}
      </ContextMenuContent>
    </ContextMenu>
  )
}

interface SidebarActionDrawerProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  actions: SidebarActionItem[]
  streamName?: string
  title?: string
  description?: string
  header?: ReactNode
  preview?: SidebarActionPreview | null
}

export function SidebarActionDrawer({
  open,
  onOpenChange,
  actions,
  streamName,
  title = "Sidebar actions",
  description = "Choose an action.",
  header,
  preview,
}: SidebarActionDrawerProps) {
  const hasVisibleContent = actions.length > 0 || preview != null || header != null || streamName != null

  if (!open && !hasVisibleContent) return null

  const resolvedHeader =
    header ??
    (preview ? (
      <div className="px-4 pt-1 pb-3">
        <div className="rounded-xl bg-muted/60 px-3.5 py-2.5">
          {(preview.authorName || preview.createdAt) && (
            <div className="mb-1 flex items-center gap-1.5 text-[13px] text-muted-foreground">
              {preview.authorName && <span className="truncate">{preview.authorName}</span>}
              {preview.authorName && preview.createdAt && <span className="text-muted-foreground/50">·</span>}
              {preview.createdAt && <RelativeTime date={preview.createdAt} className="shrink-0" />}
            </div>
          )}
          <p className="line-clamp-3 text-sm leading-snug text-foreground/80">
            <EmojiText>{preview.content}</EmojiText>
          </p>
        </div>
      </div>
    ) : null)

  return (
    <Drawer open={open} onOpenChange={onOpenChange}>
      <DrawerContent className="max-h-[85dvh]">
        <DrawerTitle className="sr-only">{title}</DrawerTitle>
        <DrawerDescription className="sr-only">{description}</DrawerDescription>

        <div className="min-h-0 overflow-y-auto">
          {streamName && (
            <div className="px-4 pt-2 pb-1">
              <p className="break-words text-base font-semibold text-foreground">{streamName}</p>
            </div>
          )}

          {resolvedHeader}

          {actions.length > 0 && (
            <div className="px-2 pb-[max(12px,env(safe-area-inset-bottom))]">
              {groupVisibleActions(actions).map((item) =>
                item.kind === "single" ? (
                  <SidebarActionDrawerEntry
                    key={item.action.id}
                    action={item.action}
                    onClose={() => {
                      onOpenChange(false)
                    }}
                  />
                ) : (
                  <SidebarActionDrawerGroup
                    key={item.members[0].id}
                    members={item.members}
                    onClose={() => {
                      onOpenChange(false)
                    }}
                  />
                )
              )}
            </div>
          )}
        </div>
      </DrawerContent>
    </Drawer>
  )
}

function SidebarActionDrawerEntry({ action, onClose }: { action: SidebarActionItem; onClose: () => void }) {
  return (
    <div>
      {action.separatorBefore && <Divider />}
      <SidebarActionDrawerRow action={action} onClose={onClose} />
    </div>
  )
}

function SidebarActionDrawerGroup({ members, onClose }: { members: SidebarActionItem[]; onClose: () => void }) {
  const [primary, ...rest] = members
  return (
    <div>
      {primary.separatorBefore && <Divider />}
      <div className="flex items-stretch overflow-hidden rounded-lg">
        <div className="min-w-0 flex-1">
          <SidebarActionDrawerRow action={primary} onClose={onClose} className="rounded-none rounded-l-lg" />
        </div>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              className="flex w-10 shrink-0 items-center justify-center rounded-r-lg border-l border-border/50 text-muted-foreground transition-colors active:bg-muted/80"
              aria-label={`${primary.label} options`}
            >
              <ChevronDown className="h-4 w-4" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" sideOffset={4} className="min-w-[220px]">
            {rest.map((member) => (
              <SidebarActionMenuRow key={member.id} action={member} onSelected={onClose} />
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  )
}

function SidebarActionDrawerRow({
  action,
  onClose,
  className: rowClassName,
}: {
  action: SidebarActionItem
  onClose: () => void
  className?: string
}) {
  const isDestructive = action.variant === "destructive"
  const className = cn(
    "flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left text-sm transition-colors",
    isDestructive ? "text-destructive active:bg-destructive/10" : "active:bg-muted/80",
    rowClassName
  )
  const content = (
    <SidebarActionContent
      action={action}
      iconClassName={cn("h-[18px] w-[18px] shrink-0", isDestructive ? "text-destructive" : "text-muted-foreground")}
    />
  )

  const handleClick = () => {
    onClose()
    void runSidebarAction(action)
  }

  let item: ReactNode
  if (action.href && action.external) {
    item = (
      <a href={action.href} target="_blank" rel="noreferrer" className={className} onClick={handleClick}>
        {content}
      </a>
    )
  } else if (action.href) {
    item = (
      <Link to={action.href} replace={action.replace} className={className} onClick={handleClick}>
        {content}
      </Link>
    )
  } else {
    item = (
      <button type="button" className={className} onClick={handleClick}>
        {content}
      </button>
    )
  }

  return item
}

function Divider() {
  return <Separator className="mx-3 my-1 w-auto bg-border/50" />
}
