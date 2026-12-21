import { useMemo, useState } from "react"
import { Bell, BellOff, Calendar as CalendarIcon, Clock, BackIcon } from "@/components/icons"
import { toast } from "sonner"
import type { SavedMessageView } from "@threahq/types"
import { Drawer, DrawerContent, DrawerTitle } from "@/components/ui/drawer"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import { useSaveMessage, useUpdateSaved } from "@/hooks/use-saved"
import { ReminderBadge } from "@/components/saved/reminder-badge"
import { REMINDER_PRESETS, computeRemindAt } from "@/lib/reminder-presets"
import { useEffectiveWorkSchedule } from "@/hooks/use-work-schedule"
import { DateTimeField } from "@/components/forms/date-time-field"
import { CustomDurationPicker } from "@/components/scheduling/custom-duration-picker"
import { deviceTimezone, parseLocalDateTime, toDateInputValue, toTimeInputValue } from "@/lib/dates"

const SHEET_PRIMARY_ACTION = "h-12 w-full text-base"

interface ReminderPickerSheetProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  workspaceId: string
  messageId: string | null
  conversationId?: string
  saved: SavedMessageView | null
}

export function ReminderPickerSheet({
  open,
  onOpenChange,
  workspaceId,
  messageId,
  conversationId,
  saved,
}: ReminderPickerSheetProps) {
  const timezone = deviceTimezone()
  const workSchedule = useEffectiveWorkSchedule(workspaceId)
  const saveMutation = useSaveMessage(workspaceId)
  const updateMutation = useUpdateSaved(workspaceId)
  const [mode, setMode] = useState<"presets" | "custom">("presets")
  const [durationOpen, setDurationOpen] = useState(false)
  const [customDate, setCustomDate] = useState("")
  const [customTime, setCustomTime] = useState("")

  const minDate = useMemo(() => toDateInputValue(new Date()), [open, mode])

  const openCustom = () => {
    setDurationOpen(false)
    const baseline = saved?.remindAt ? new Date(saved.remindAt) : new Date(Date.now() + 15 * 60_000)
    setCustomDate(toDateInputValue(baseline))
    setCustomTime(toTimeInputValue(baseline))
    setMode("custom")
  }

  const resetAndClose = () => {
    setMode("presets")
    setDurationOpen(false)
    setCustomDate("")
    setCustomTime("")
    onOpenChange(false)
  }

  const setReminder = (date: Date | null) => {
    if (!saved) {
      if (!messageId) return
      saveMutation.mutate(
        { messageId, conversationId, remindAt: date?.toISOString() ?? null },
        {
          onSuccess: () => {
            resetAndClose()
          },
          onError: () => toast.error("Could not save"),
        }
      )
      return
    }
    updateMutation.mutate(
      { savedId: saved.id, input: { remindAt: date?.toISOString() ?? null } },
      {
        onSuccess: () => {
          resetAndClose()
        },
        onError: () => toast.error("Could not update reminder"),
      }
    )
  }

  const handleCustom = () => {
    const parsed = parseLocalDateTime(customDate, customTime)
    if (!parsed) {
      toast.error("Invalid date")
      return
    }
    setReminder(parsed)
  }

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) {
      setMode("presets")
      setDurationOpen(false)
      setCustomDate("")
      setCustomTime("")
    }
    onOpenChange(nextOpen)
  }

  return (
    <Drawer open={open} onOpenChange={handleOpenChange}>
      <DrawerContent className="max-h-[85dvh] overflow-y-auto">
        <div className="flex flex-col px-5 pt-3 pb-6 pb-safe">
          <div className="flex items-center justify-between mb-4">
            <div className="flex items-center gap-2">
              {mode === "custom" && (
                <Button
                  variant="ghost"
                  size="icon"
                  className="-ml-2 rounded-full"
                  onClick={() => setMode("presets")}
                  aria-label="Back to presets"
                >
                  <BackIcon className="h-5 w-5" />
                </Button>
              )}
              <DrawerTitle className="text-lg font-semibold">{resolveTitle(mode, saved)}</DrawerTitle>
            </div>
            {saved && mode === "presets" && (
              <ReminderBadge remindAt={saved.remindAt} reminderSentAt={saved.reminderSentAt} className="text-xs" />
            )}
          </div>

          {mode === "presets" ? (
            <div className="flex flex-col gap-1">
              {REMINDER_PRESETS.map((preset) => (
                <SheetMenuButton
                  key={preset.label}
                  onClick={() => setReminder(computeRemindAt(preset, new Date(), timezone, workSchedule))}
                >
                  <Bell className="h-4 w-4 text-muted-foreground" />
                  {preset.label}
                </SheetMenuButton>
              ))}
              <SheetMenuButton onClick={() => setDurationOpen((prev) => !prev)}>
                <Clock className="h-4 w-4 text-muted-foreground" />
                Custom duration…
              </SheetMenuButton>
              {durationOpen && (
                <CustomDurationPicker
                  onSubmit={setReminder}
                  disabled={saveMutation.isPending || updateMutation.isPending}
                  submitLabel="Set reminder"
                  className="flex-wrap px-3 py-1.5"
                  controlClassName="h-11"
                  buttonClassName="h-11"
                />
              )}
              <SheetMenuButton onClick={openCustom}>
                <CalendarIcon className="h-4 w-4 text-muted-foreground" />
                Pick a time…
              </SheetMenuButton>
              {saved?.remindAt && (
                <SheetMenuButton onClick={() => setReminder(null)}>
                  <BellOff className="h-4 w-4 text-muted-foreground" />
                  Clear reminder
                </SheetMenuButton>
              )}
            </div>
          ) : (
            <div className="flex flex-col gap-4">
              <DateTimeField
                date={customDate}
                time={customTime}
                onDateChange={setCustomDate}
                onTimeChange={setCustomTime}
                minDate={minDate}
              />
              <Button
                className={SHEET_PRIMARY_ACTION}
                onClick={handleCustom}
                disabled={!customDate || !customTime || saveMutation.isPending || updateMutation.isPending}
              >
                Set reminder
              </Button>
            </div>
          )}
        </div>
      </DrawerContent>
    </Drawer>
  )
}

function resolveTitle(mode: "presets" | "custom", saved: SavedMessageView | null): string {
  if (mode === "custom") return "Pick a reminder time"
  return saved ? "Reminder" : "Save & remind"
}

interface SheetMenuButtonProps {
  children: React.ReactNode
  onClick: () => void
  className?: string
}

function SheetMenuButton({ children, onClick, className }: SheetMenuButtonProps) {
  return (
    <Button
      size="lg"
      variant="ghost"
      onClick={onClick}
      className={cn("w-full justify-start gap-3 text-sm font-normal px-3", className)}
    >
      {children}
    </Button>
  )
}
