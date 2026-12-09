import { useRef } from "react"
import {
  ResponsiveAlertDialog,
  ResponsiveAlertDialogAction,
  ResponsiveAlertDialogCancel,
  ResponsiveAlertDialogContent,
  ResponsiveAlertDialogDescription,
  ResponsiveAlertDialogFooter,
  ResponsiveAlertDialogHeader,
  ResponsiveAlertDialogTitle,
} from "@/components/ui/responsive-alert-dialog"

interface DeleteDraftConfirmDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  onConfirm: () => void
  count?: number
  focusConfirm?: boolean
  onCloseAutoFocus?: (event: Event) => void
}

export function DeleteDraftConfirmDialog({
  open,
  onOpenChange,
  onConfirm,
  count,
  focusConfirm = false,
  onCloseAutoFocus,
}: DeleteDraftConfirmDialogProps) {
  const confirmRef = useRef<HTMLButtonElement>(null)
  const isBulk = count != null && count > 1
  const title = isBulk ? `Delete ${count} drafts?` : "Delete this draft?"
  const description = isBulk
    ? `This action cannot be undone. ${count} drafts will be permanently deleted.`
    : "This action cannot be undone. The draft will be permanently deleted."

  return (
    <ResponsiveAlertDialog open={open} onOpenChange={onOpenChange}>
      <ResponsiveAlertDialogContent
        onOpenAutoFocus={(event) => {
          if (!focusConfirm) return
          event.preventDefault()
          confirmRef.current?.focus()
        }}
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <ResponsiveAlertDialogHeader>
          <ResponsiveAlertDialogTitle>{title}</ResponsiveAlertDialogTitle>
          <ResponsiveAlertDialogDescription>{description}</ResponsiveAlertDialogDescription>
        </ResponsiveAlertDialogHeader>
        <ResponsiveAlertDialogFooter>
          <ResponsiveAlertDialogCancel>Cancel</ResponsiveAlertDialogCancel>
          <ResponsiveAlertDialogAction ref={confirmRef} onClick={onConfirm}>
            Delete
          </ResponsiveAlertDialogAction>
        </ResponsiveAlertDialogFooter>
      </ResponsiveAlertDialogContent>
    </ResponsiveAlertDialog>
  )
}
