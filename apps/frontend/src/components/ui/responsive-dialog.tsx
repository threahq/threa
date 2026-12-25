import * as React from "react"
import { Slot } from "@radix-ui/react-slot"
import { useIsMobile } from "@/hooks/use-mobile"
import { ResponsiveModeProvider, useResponsiveMode } from "./responsive-mode"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "./dialog"
import {
  Drawer,
  DrawerClose,
  DrawerContent,
  DrawerDescription,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
  DrawerTrigger,
} from "./drawer"
import { FadeScroll } from "@/components/ui/scroll-area"
import { cn } from "@/lib/utils"
import type { HistoryEntryProp } from "./history-back-close"

const DEFAULT_SNAP_POINTS = [0.8, 1] as const
const DEFAULT_ACTIVE_SNAP = 0.8

const DisableSnapPointsContext = React.createContext(false)
const ActiveSnapPointContext = React.createContext<number | string | null>(null)
const DeferredOpenContext = React.createContext<(() => void) | null>(null)

function getSnapPointOffset(activeSnapPoint: number | string | null): string {
  if (typeof activeSnapPoint === "number") {
    return `${Math.max(0, Math.round((1 - activeSnapPoint) * 10_000) / 100)}dvh`
  }
  return activeSnapPoint ? `max(0px, calc(100dvh - ${activeSnapPoint}))` : "0px"
}

interface ResponsiveDialogProps extends HistoryEntryProp {
  children: React.ReactNode
  open?: boolean
  onOpenChange?: (open: boolean) => void
  snapPoints?: (number | string)[]
  disableSnapPoints?: boolean
}

function ResponsiveDialog({ children, snapPoints, disableSnapPoints, historyEntry, ...props }: ResponsiveDialogProps) {
  const isMobile = useIsMobile()
  const resolvedSnaps = React.useMemo(() => snapPoints ?? [...DEFAULT_SNAP_POINTS], [snapPoints])
  const [activeSnap, setActiveSnap] = React.useState<number | string | null>(
    () => resolvedSnaps[0] ?? DEFAULT_ACTIVE_SNAP
  )

  const handleOpenChange = React.useCallback(
    (open: boolean) => {
      if (open) setActiveSnap(resolvedSnaps[0])
      props.onOpenChange?.(open)
    },
    [props.onOpenChange, resolvedSnaps]
  )

  const [opened, setOpened] = React.useState(props.open !== false)
  if (props.open && !opened) setOpened(true)
  const openDeferred = React.useCallback(() => handleOpenChange(true), [handleOpenChange])
  if (!opened) return <DeferredOpenContext.Provider value={openDeferred}>{children}</DeferredOpenContext.Provider>

  let root: React.ReactNode
  if (isMobile && disableSnapPoints) {
    root = (
      <DisableSnapPointsContext.Provider value={true}>
        <Drawer open={props.open} onOpenChange={props.onOpenChange} historyEntry={historyEntry}>
          {children}
        </Drawer>
      </DisableSnapPointsContext.Provider>
    )
  } else if (isMobile) {
    root = (
      <ActiveSnapPointContext.Provider value={activeSnap}>
        <Drawer
          open={props.open}
          onOpenChange={handleOpenChange}
          snapPoints={resolvedSnaps}
          activeSnapPoint={activeSnap}
          setActiveSnapPoint={setActiveSnap}
          fadeFromIndex={resolvedSnaps.length - 1}
          historyEntry={historyEntry}
        >
          {children}
        </Drawer>
      </ActiveSnapPointContext.Provider>
    )
  } else {
    root = (
      <Dialog {...props} historyEntry={historyEntry}>
        {children}
      </Dialog>
    )
  }

  return <ResponsiveModeProvider isMobile={isMobile}>{root}</ResponsiveModeProvider>
}

const ResponsiveDialogTrigger = React.forwardRef<
  HTMLButtonElement,
  React.ComponentPropsWithoutRef<typeof DialogTrigger>
>(({ className, asChild, onClick, ...props }, ref) => {
  const isMobile = useResponsiveMode()
  const openDeferred = React.useContext(DeferredOpenContext)
  if (openDeferred) {
    const Bare = asChild ? Slot : "button"
    return (
      <Bare
        ref={ref}
        type={asChild ? undefined : "button"}
        aria-haspopup="dialog"
        aria-expanded={false}
        className={className}
        {...props}
        onClick={(event: React.MouseEvent<HTMLButtonElement>) => {
          onClick?.(event)
          if (!event.defaultPrevented) openDeferred()
        }}
      />
    )
  }
  const Comp = isMobile ? DrawerTrigger : DialogTrigger
  return <Comp ref={ref} className={className} asChild={asChild} onClick={onClick} {...props} />
})
ResponsiveDialogTrigger.displayName = "ResponsiveDialogTrigger"

const ResponsiveDialogClose = React.forwardRef<HTMLButtonElement, React.ComponentPropsWithoutRef<typeof DialogClose>>(
  ({ className, ...props }, ref) => {
    const isMobile = useResponsiveMode()
    const Comp = isMobile ? DrawerClose : DialogClose
    return <Comp ref={ref} className={className} {...props} />
  }
)
ResponsiveDialogClose.displayName = "ResponsiveDialogClose"

interface ResponsiveDialogContentProps extends React.ComponentPropsWithoutRef<typeof DialogContent> {
  desktopClassName?: string
  drawerClassName?: string
}

const ResponsiveDialogContent = React.forwardRef<HTMLDivElement, ResponsiveDialogContentProps>(
  ({ className, desktopClassName, drawerClassName, children, hideCloseButton, ...props }, ref) => {
    const isMobile = useResponsiveMode()
    const noSnapPoints = React.useContext(DisableSnapPointsContext)
    const activeSnapPoint = React.useContext(ActiveSnapPointContext)
    if (React.useContext(DeferredOpenContext)) return null

    if (isMobile) {
      return (
        <DrawerContent
          ref={ref}
          className={cn(noSnapPoints ? null : "h-[100dvh]", drawerClassName, className)}
          {...props}
        >
          {children}
          {!noSnapPoints && (
            <div
              data-slot="drawer-snap-spacer"
              aria-hidden
              className="shrink-0 transition-[height] duration-500 [transition-timing-function:cubic-bezier(0.32,0.72,0,1)]"
              style={{ height: getSnapPointOffset(activeSnapPoint) }}
            />
          )}
        </DrawerContent>
      )
    }

    return (
      <DialogContent ref={ref} className={cn(desktopClassName, className)} hideCloseButton={hideCloseButton} {...props}>
        {children}
      </DialogContent>
    )
  }
)
ResponsiveDialogContent.displayName = "ResponsiveDialogContent"

function ResponsiveDialogHeader({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  const isMobile = useResponsiveMode()

  if (isMobile) {
    return <DrawerHeader className={cn("text-left p-0 px-4 pb-2", className)} {...props} />
  }

  return <DialogHeader className={className} {...props} />
}
ResponsiveDialogHeader.displayName = "ResponsiveDialogHeader"

function ResponsiveDialogFooter({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  const isMobile = useResponsiveMode()

  if (isMobile) {
    return <DrawerFooter className={cn("pb-[max(16px,env(safe-area-inset-bottom))]", className)} {...props} />
  }

  return <DialogFooter className={className} {...props} />
}
ResponsiveDialogFooter.displayName = "ResponsiveDialogFooter"

const ResponsiveDialogTitle = React.forwardRef<HTMLHeadingElement, React.ComponentPropsWithoutRef<typeof DialogTitle>>(
  ({ className, ...props }, ref) => {
    const isMobile = useResponsiveMode()

    if (isMobile) {
      return <DrawerTitle ref={ref} className={className} {...props} />
    }

    return <DialogTitle ref={ref} className={className} {...props} />
  }
)
ResponsiveDialogTitle.displayName = "ResponsiveDialogTitle"

const ResponsiveDialogDescription = React.forwardRef<
  HTMLParagraphElement,
  React.ComponentPropsWithoutRef<typeof DialogDescription>
>(({ className, ...props }, ref) => {
  const isMobile = useResponsiveMode()

  if (isMobile) {
    return <DrawerDescription ref={ref} className={className} {...props} />
  }

  return <DialogDescription ref={ref} className={className} {...props} />
})
ResponsiveDialogDescription.displayName = "ResponsiveDialogDescription"

const ResponsiveDialogBody = React.forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement>>(
  ({ className, ...props }, ref) => <FadeScroll ref={ref} className={cn("flex-1 px-4 sm:px-6", className)} {...props} />
)
ResponsiveDialogBody.displayName = "ResponsiveDialogBody"

export {
  ResponsiveDialog,
  ResponsiveDialogTrigger,
  ResponsiveDialogClose,
  ResponsiveDialogContent,
  ResponsiveDialogHeader,
  ResponsiveDialogFooter,
  ResponsiveDialogTitle,
  ResponsiveDialogDescription,
  ResponsiveDialogBody,
}
