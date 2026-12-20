import { useCallback, useMemo, useRef, useState } from "react"
import { Link } from "react-router-dom"
import { ArrowLeft, CalendarClock, ChevronDown, ChevronRight } from "lucide-react"
import type { ScheduledMessageView } from "@threahq/types"
import { Button } from "@/components/ui/button"
import { EmojiText } from "@/components/workspace-emoji"
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { MetaLine } from "@/components/ui/meta-line"
import { cn } from "@/lib/utils"
import { stripMarkdownToInline } from "@/lib/markdown"
import { formatFutureTime, formatSendCountdown } from "@/lib/dates"
import { useScheduledList, useCancelScheduled, useSendScheduledNow } from "@/hooks"
import { useInputMode } from "@/hooks/use-input-mode"
import { composerPopoverAlign, useComposerActionSide } from "@/hooks/use-composer-action-side"
import { useTouchCapable } from "@/hooks/use-touch-capable"
import { useLongPress } from "@/hooks/use-long-press"
import { usePreferencesOptional } from "@/contexts"
import { REMINDER_PRESETS, computeRemindAt, type ReminderPreset } from "@/lib/reminder-presets"
import { useEffectiveWorkSchedule } from "@/hooks/use-work-schedule"
import type { WorkSchedule } from "@threahq/types"
import { DateTimeField } from "@/components/forms/date-time-field"
import { deviceTimezone, parseLocalDateTime, toDateInputValue, toTimeInputValue } from "@/lib/dates"
import { ScheduledEditDialog } from "@/components/scheduled/scheduled-edit-dialog"
import { ScheduledActionDrawer } from "@/components/scheduled/scheduled-action-drawer"
import { ScheduledActions } from "@/components/scheduled/scheduled-actions"
import { CustomDurationPicker } from "@/components/scheduling/custom-duration-picker"
import { keepEditorFocusProps } from "@/lib/keep-editor-focus"
import {
  useRegisterScheduledMessagesOpen,
  useReportScheduledCount,
  useStashedDraftsBridge,
} from "./stashed-drafts-open-context"
import type { ComposerSubmitOptions } from "./message-composer"
import { useComposerAnchor } from "./use-composer-anchor"

interface ScheduledMessagesPickerProps {
  workspaceId: string
  streamId: string
  canSchedule: boolean
  onSchedule: (when: Date, options?: ComposerSubmitOptions) => void
  controlsDisabled?: boolean
  size?: "compact" | "fab"
}

type Mode = "list" | "picking"

export function ScheduledMessagesPicker({
  workspaceId,
  streamId,
  canSchedule,
  onSchedule,
  controlsDisabled = false,
  size = "compact",
}: ScheduledMessagesPickerProps) {
  const [open, setOpen] = useState(false)
  const [mode, setMode] = useState<Mode>("list")
  const [customDate, setCustomDate] = useState<string>("")
  const [customTime, setCustomTime] = useState<string>("")
  const [customMinDate, setCustomMinDate] = useState<string>("")
  const [showCustom, setShowCustom] = useState(false)
  const [showDuration, setShowDuration] = useState(false)
  const [editing, setEditing] = useState<ScheduledMessageView | null>(null)
  const [actionTarget, setActionTarget] = useState<ScheduledMessageView | null>(null)
  const { setTriggerRef, anchor } = useComposerAnchor(open)

  const { items } = useScheduledList(workspaceId, "pending", streamId)
  const cancelMutation = useCancelScheduled(workspaceId)
  const sendNowMutation = useSendScheduledNow(workspaceId)
  const isTouchInput = useInputMode() === "touch"
  const actionSide = useComposerActionSide()
  const timezone = deviceTimezone()
  const prefTimezone = usePreferencesOptional()?.preferences?.timezone ?? null
  const workSchedule = useEffectiveWorkSchedule(workspaceId)

  const count = items.length
  useReportScheduledCount(count)
  const now = useMemo(() => new Date(), [open])

  const triggerSizeClass = size === "fab" ? "h-[30px] w-[30px] rounded-md bg-background shadow-md" : "h-7 w-7"
  const triggerIconClass = size === "fab" ? "h-4 w-4" : "h-3.5 w-3.5"

  const resetToList = () => {
    setMode("list")
    setShowCustom(false)
    setShowDuration(false)
    setCustomDate("")
    setCustomTime("")
  }

  const openFromFoot = useCallback(() => {
    if (!controlsDisabled) setOpen(true)
  }, [controlsDisabled])
  useRegisterScheduledMessagesOpen(openFromFoot)
  const bridge = useStashedDraftsBridge()
  const handedOffRef = useRef(false)
  const focusProps = keepEditorFocusProps(isTouchInput)
  const handleCloseAutoFocus = (event: Event) => {
    focusProps.onCloseAutoFocus?.(event)
    if (!handedOffRef.current || !bridge) return
    handedOffRef.current = false
    event.preventDefault()
    bridge.focusComposer()
  }

  const handleOpenChange = (next: boolean) => {
    if (controlsDisabled && next) return
    setOpen(next)
    if (!next) resetToList()
  }

  const enterPickingMode = () => {
    setMode("picking")
    setShowCustom(false)
    setShowDuration(false)
  }

  const finishSchedule = (when: Date) => {
    const schedule = (options?: ComposerSubmitOptions) => onSchedule(when, options)
    if (bridge) {
      handedOffRef.current = true
      bridge.askBeforeSend(schedule, "Schedule")
    } else {
      schedule()
    }
    setOpen(false)
    resetToList()
  }

  const handlePreset = (preset: ReminderPreset, overrideTz?: string) => {
    finishSchedule(computeRemindAt(preset, new Date(), overrideTz ?? timezone, workSchedule))
  }

  const handleDurationSubmit = (when: Date) => {
    finishSchedule(when)
  }

  const handleCustomSubmit = () => {
    const when = parseLocalDateTime(customDate, customTime)
    if (!when) return
    const minMs = Date.now() + 30_000
    finishSchedule(when.getTime() < minMs ? new Date(minMs) : when)
  }

  const previewLabel = useMemo(() => {
    const d = parseLocalDateTime(customDate, customTime)
    if (!d) return null
    return formatFutureTime(d, new Date(), { timezone })
  }, [customDate, customTime, timezone])

  const handleEdit = (scheduled: ScheduledMessageView) => {
    setOpen(false)
    setTimeout(() => setEditing(scheduled), 0)
  }

  const handleRequestActions = (scheduled: ScheduledMessageView) => {
    setOpen(false)
    setTimeout(() => setActionTarget(scheduled), 0)
  }

  return (
    <>
      <Popover open={open} onOpenChange={handleOpenChange}>
        {anchor && <PopoverAnchor virtualRef={{ current: anchor }} />}
        <Tooltip>
          <TooltipTrigger asChild>
            <PopoverTrigger asChild>
              <Button
                ref={setTriggerRef}
                type="button"
                variant={size === "fab" ? "outline" : "ghost"}
                size="icon"
                aria-label={count > 0 ? `Scheduled (${count} pending)` : "Scheduled"}
                className={cn("relative shrink-0 p-0", triggerSizeClass)}
                disabled={controlsDisabled}
                onPointerDown={size === "fab" ? (e) => e.preventDefault() : undefined}
              >
                <CalendarClock className={triggerIconClass} />
                {count > 0 && (
                  <span
                    className="absolute top-1 right-1 h-1.5 w-1.5 rounded-full bg-muted-foreground/60 pointer-events-none"
                    aria-hidden
                  />
                )}
              </Button>
            </PopoverTrigger>
          </TooltipTrigger>
          <TooltipContent side="top" className="text-xs">
            Scheduled
          </TooltipContent>
        </Tooltip>

        <PopoverContent
          align={composerPopoverAlign(actionSide)}
          side="top"
          sideOffset={8}
          className="w-80 p-0"
          {...focusProps}
          onCloseAutoFocus={handleCloseAutoFocus}
        >
          {mode === "list" ? (
            <ListMode
              workspaceId={workspaceId}
              items={items}
              count={count}
              now={now}
              timezone={timezone}
              canSchedule={canSchedule}
              onClose={() => handleOpenChange(false)}
              onSchedulePress={enterPickingMode}
              onEdit={handleEdit}
              onSendNow={(id) => sendNowMutation.mutate(id)}
              onCancel={(id) => cancelMutation.mutate(id)}
              onRequestActions={handleRequestActions}
            />
          ) : (
            <PickingMode
              timezone={timezone}
              prefTimezone={prefTimezone}
              workSchedule={workSchedule}
              showCustom={showCustom}
              showDuration={showDuration}
              customDate={customDate}
              customTime={customTime}
              customMinDate={customMinDate}
              previewLabel={previewLabel}
              onBack={resetToList}
              onPreset={handlePreset}
              onDurationSubmit={handleDurationSubmit}
              onToggleDuration={() => setShowDuration((prev) => !prev)}
              onShowCustom={() => {
                const seed = new Date(Date.now() + 60 * 60_000)
                setCustomMinDate(toDateInputValue(new Date()))
                setCustomDate(toDateInputValue(seed))
                setCustomTime(toTimeInputValue(seed))
                setShowDuration(false)
                setShowCustom(true)
              }}
              onCustomDateChange={setCustomDate}
              onCustomTimeChange={setCustomTime}
              onCustomSubmit={handleCustomSubmit}
            />
          )}
        </PopoverContent>
      </Popover>
      <ScheduledEditDialog workspaceId={workspaceId} scheduled={editing} onClose={() => setEditing(null)} />
      {actionTarget && (
        <ScheduledActionDrawer
          open
          onOpenChange={(next) => {
            if (!next) setActionTarget(null)
          }}
          scheduled={actionTarget}
          onEdit={() => {
            setActionTarget(null)
            setTimeout(() => setEditing(actionTarget), 0)
          }}
          onSendNow={(id) => sendNowMutation.mutate(id)}
          onCancel={(id) => cancelMutation.mutate(id)}
        />
      )}
    </>
  )
}

interface ListModeProps {
  workspaceId: string
  items: ScheduledMessageView[]
  count: number
  now: Date
  timezone: string
  canSchedule: boolean
  onClose: () => void
  onSchedulePress: () => void
  onEdit: (scheduled: ScheduledMessageView) => void
  onSendNow: (id: string) => void
  onCancel: (id: string) => void
  onRequestActions: (scheduled: ScheduledMessageView) => void
}

function ListMode({
  workspaceId,
  items,
  count,
  now,
  timezone,
  canSchedule,
  onClose,
  onSchedulePress,
  onEdit,
  onSendNow,
  onCancel,
  onRequestActions,
}: ListModeProps) {
  return (
    <>
      <div className="flex items-center justify-between gap-2 px-3 py-2 border-b">
        <p className="text-sm font-medium">
          Scheduled
          {count > 0 && <span className="text-muted-foreground font-normal ml-1.5">({count})</span>}
        </p>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-7 px-2 gap-1 text-xs"
          onClick={onSchedulePress}
          disabled={!canSchedule}
        >
          <CalendarClock className="h-3.5 w-3.5" />
          <span>Schedule send</span>
          <ChevronRight className="h-3 w-3 text-muted-foreground" />
        </Button>
      </div>

      {items.length === 0 ? (
        <div className="px-3 py-6 text-center text-xs text-muted-foreground">
          {canSchedule
            ? "Nothing queued for this stream yet. Use Schedule send to queue this message for later."
            : "Nothing queued for this stream yet. Type a message and use Schedule send to queue one."}
        </div>
      ) : (
        <>
          <ul className="max-h-64 overflow-y-auto py-1" role="list">
            {items.map((scheduled) => (
              <ScheduledRow
                key={scheduled.id}
                scheduled={scheduled}
                now={now}
                timezone={timezone}
                onEdit={onEdit}
                onSendNow={onSendNow}
                onCancel={onCancel}
                onRequestActions={onRequestActions}
              />
            ))}
          </ul>
          <div className="border-t px-3 py-1.5 text-right">
            <Link
              to={`/w/${workspaceId}/scheduled`}
              onClick={onClose}
              className="text-xs text-muted-foreground hover:text-foreground"
            >
              View all →
            </Link>
          </div>
        </>
      )}
    </>
  )
}

interface PickingModeProps {
  timezone: string
  prefTimezone: string | null
  workSchedule: WorkSchedule
  showCustom: boolean
  showDuration: boolean
  customDate: string
  customTime: string
  customMinDate: string
  previewLabel: string | null
  onBack: () => void
  onPreset: (preset: ReminderPreset, overrideTz?: string) => void
  onDurationSubmit: (when: Date) => void
  onToggleDuration: () => void
  onShowCustom: () => void
  onCustomDateChange: (value: string) => void
  onCustomTimeChange: (value: string) => void
  onCustomSubmit: () => void
}

function PickingMode({
  timezone,
  prefTimezone,
  workSchedule,
  showCustom,
  showDuration,
  customDate,
  customTime,
  customMinDate,
  previewLabel,
  onBack,
  onPreset,
  onDurationSubmit,
  onToggleDuration,
  onShowCustom,
  onCustomDateChange,
  onCustomTimeChange,
  onCustomSubmit,
}: PickingModeProps) {
  const canSubmit = Boolean(customDate && customTime)
  return (
    <>
      <div className="flex items-center gap-2 px-3 py-2 border-b">
        <Button type="button" variant="ghost" size="icon" className="h-6 w-6" aria-label="Back" onClick={onBack}>
          <ArrowLeft className="h-3.5 w-3.5" />
        </Button>
        <p className="text-sm font-medium">Schedule send</p>
      </div>

      {!showCustom ? (
        <div className="flex flex-col py-1">
          {REMINDER_PRESETS.map((preset) => (
            <PresetRow
              key={preset.label}
              preset={preset}
              timezone={timezone}
              prefTimezone={prefTimezone}
              workSchedule={workSchedule}
              onPreset={onPreset}
            />
          ))}
          <button
            type="button"
            onClick={onToggleDuration}
            aria-expanded={showDuration}
            className="rounded-md mx-1 px-2 py-1.5 text-left text-sm hover:bg-accent"
          >
            Custom duration…
          </button>
          {showDuration && (
            <CustomDurationPicker
              onSubmit={onDurationSubmit}
              submitLabel="Schedule"
              preview={(date) => formatFutureTime(date, new Date(), { timezone })}
              className="mx-1"
              controlClassName="h-11"
              buttonClassName="h-11"
            />
          )}
          <button
            type="button"
            onClick={onShowCustom}
            className="rounded-md mx-1 px-2 py-1.5 text-left text-sm hover:bg-accent"
          >
            Pick a time…
          </button>
        </div>
      ) : (
        <div className="flex flex-col gap-3 p-3">
          <DateTimeField
            date={customDate}
            time={customTime}
            onDateChange={onCustomDateChange}
            onTimeChange={onCustomTimeChange}
            minDate={customMinDate}
            density="compact"
          />
          {previewLabel && <div className="text-xs text-muted-foreground">Sends {previewLabel}</div>}
          <div className="flex justify-end gap-2 pt-1">
            <Button type="button" size="sm" onClick={onCustomSubmit} disabled={!canSubmit}>
              Schedule
            </Button>
          </div>
        </div>
      )}
    </>
  )
}

interface PresetRowProps {
  preset: ReminderPreset
  timezone: string
  prefTimezone: string | null
  workSchedule: WorkSchedule
  onPreset: (preset: ReminderPreset, overrideTz?: string) => void
}

function PresetRow({ preset, timezone, prefTimezone, workSchedule, onPreset }: PresetRowProps) {
  const now = useMemo(() => new Date(), [])
  const localDate = useMemo(
    () => computeRemindAt(preset, now, timezone, workSchedule),
    [preset, now, timezone, workSchedule]
  )
  const prefDate = useMemo(() => {
    if (preset.kind !== "calendar") return null
    if (!prefTimezone || prefTimezone === timezone) return null
    return computeRemindAt(preset, now, prefTimezone, workSchedule)
  }, [preset, now, timezone, prefTimezone, workSchedule])
  const hasAlt = prefDate !== null && prefDate.getTime() !== localDate.getTime()
  const localLabel = formatFutureTime(localDate, now, { timezone })
  const prefLabel = prefDate ? formatFutureTime(prefDate, now, { timezone }) : null

  if (!hasAlt) {
    return (
      <button
        type="button"
        onClick={() => onPreset(preset)}
        className="flex items-center justify-between rounded-md mx-1 px-2 py-1.5 text-left text-sm hover:bg-accent"
      >
        <span>{preset.label}</span>
        <span className="text-xs text-muted-foreground">{localLabel}</span>
      </button>
    )
  }

  return (
    <div className="flex items-stretch mx-1">
      <button
        type="button"
        onClick={() => onPreset(preset)}
        className="flex flex-1 items-center justify-between gap-2 rounded-md rounded-r-none px-2 py-1.5 text-left text-sm hover:bg-accent focus-visible:bg-accent focus:outline-none"
      >
        <span>{preset.label}</span>
        <span className="text-xs text-muted-foreground">{localLabel}</span>
      </button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-label={`Other timezones for ${preset.label}`}
            className="flex items-center justify-center rounded-md rounded-l-none border-l border-border/50 px-2 hover:bg-accent focus-visible:bg-accent focus:outline-none"
          >
            <ChevronDown className="h-4 w-4 text-muted-foreground" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent side="right" align="start" sideOffset={4} alignOffset={-4} className="min-w-[160px]">
          <DropdownMenuItem className="cursor-pointer font-medium" onSelect={() => onPreset(preset)}>
            {localLabel}
          </DropdownMenuItem>
          <Tooltip>
            <TooltipTrigger asChild>
              <DropdownMenuItem className="cursor-pointer" onSelect={() => onPreset(preset, prefTimezone ?? undefined)}>
                {prefLabel}
              </DropdownMenuItem>
            </TooltipTrigger>
            <TooltipContent side="right" className="text-xs">
              From your timezone preference ({prefTimezone})
            </TooltipContent>
          </Tooltip>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}

interface ScheduledRowProps {
  scheduled: ScheduledMessageView
  now: Date
  timezone: string
  onEdit: (scheduled: ScheduledMessageView) => void
  onSendNow: (id: string) => void
  onCancel: (id: string) => void
  onRequestActions: (scheduled: ScheduledMessageView) => void
}

function ScheduledRow({ scheduled, now, timezone, onEdit, onSendNow, onCancel, onRequestActions }: ScheduledRowProps) {
  const touchCapable = useTouchCapable()
  const longPress = useLongPress({
    enabled: touchCapable,
    onLongPress: () => onRequestActions(scheduled),
  })

  const preview = useMemo(
    () => stripMarkdownToInline(scheduled.contentMarkdown).trim() || "(empty)",
    [scheduled.contentMarkdown]
  )
  const scheduledFor = useMemo(() => new Date(scheduled.scheduledFor), [scheduled.scheduledFor])
  const label = formatSendCountdown(scheduledFor, now, { timezone })
  const attachmentCount = scheduled.attachmentIds.length

  return (
    <li>
      <div
        className={cn(
          "group reveal-host flex items-start gap-2 px-3 py-2 hover:bg-muted/60 focus-within:bg-muted/60",
          longPress.isPressed && "bg-muted/60"
        )}
        onTouchStart={longPress.handlers.onTouchStart}
        onTouchEnd={longPress.handlers.onTouchEnd}
        onTouchMove={longPress.handlers.onTouchMove}
        onContextMenu={longPress.handlers.onContextMenu}
      >
        <button
          type="button"
          onClick={() => onEdit(scheduled)}
          className="min-w-0 flex-1 text-left focus:outline-none"
          title="Edit scheduled message"
        >
          <p className="text-sm line-clamp-2 break-words">
            <EmojiText>{preview}</EmojiText>
          </p>
          <p className="text-[11px] text-muted-foreground mt-0.5">
            <MetaLine parts={[label, attachmentCount > 0 && `${attachmentCount} 📎`]} />
          </p>
        </button>
        <div className="flex shrink-0 items-center gap-1 reveal-actions-hover-only">
          <ScheduledActions
            scheduled={scheduled}
            variant="hover-cluster"
            onEdit={() => onEdit(scheduled)}
            onSendNow={onSendNow}
            onCancel={onCancel}
          />
        </div>
      </div>
    </li>
  )
}
