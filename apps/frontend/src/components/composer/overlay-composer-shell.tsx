import { type ReactNode } from "react"
import { X } from "lucide-react"
import { ResponsiveDialog, ResponsiveDialogContent, ResponsiveDialogTitle } from "@/components/ui/responsive-dialog"
import { Button } from "@/components/ui/button"

export interface OverlayComposerShellProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  header: ReactNode
  children: ReactNode
}

export function OverlayComposerShell({ open, onOpenChange, title, header, children }: OverlayComposerShellProps) {
  return (
    <ResponsiveDialog open={open} onOpenChange={onOpenChange} disableSnapPoints>
      <ResponsiveDialogContent
        hideCloseButton
        desktopClassName="overlay-composer-content flex h-[85vh] max-h-[760px] w-[92vw] max-w-[820px] flex-col gap-0 overflow-hidden p-0"
        drawerClassName="mt-0 flex h-[92dvh] flex-col gap-0 p-0"
        onOpenAutoFocus={(e) => {
          e.preventDefault()
        }}
        onPointerDownOutside={(e) => {
          if ((e.target as HTMLElement).closest('[role="listbox"]')) e.preventDefault()
        }}
        onEscapeKeyDown={(e) => {
          const active = document.activeElement as HTMLElement | null
          if (document.querySelector('[role="listbox"]')) {
            e.preventDefault()
            return
          }
          const editable = active?.closest<HTMLElement>('[contenteditable="true"]')
          if (editable) {
            e.preventDefault()
            editable.blur()
          }
        }}
      >
        <ResponsiveDialogTitle className="sr-only">{title}</ResponsiveDialogTitle>
        <header className="flex h-14 shrink-0 items-center gap-2 border-b px-3 sm:px-4">
          <div className="min-w-0 flex-1">{header}</div>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label="Close editor"
            className="h-8 w-8 shrink-0"
            onClick={() => onOpenChange(false)}
          >
            <X className="h-4 w-4" />
          </Button>
        </header>
        <div className="relative flex min-h-0 flex-1 flex-col">{children}</div>
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  )
}
