import { useCallback, useMemo, useRef, useState } from "react"
import { Link } from "react-router-dom"
import { ArrowLeft, CalendarClock, ChevronDown, ChevronRight } from "lucide-react"
import type { ScheduledMessageView } from "@threahq/types"
import { Button } from "@/components/ui/button"
import { EmojiText } from "@/components/workspace-emoji"
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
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
import { parseLocalDateTime, toDateInputValue, toTimeInputValue } from "@/lib/dates"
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
  /** Scope the popover to a single stream (the composer's current stream). */
  streamId: string
  /** True when the composer has something worth scheduling — controls the "Schedule send" button. */
  canSchedule: boolean
  /** Called when the user picks a time. Composer-side handler runs the schedule mutation. */
  onSchedule: (when: Date, options?: ComposerSubmitOptions) => void
  /** When `controlsDisabled`, the trigger button is disabled (e.g. composer is sending). */
  controlsDisabled?: boolean
  /**
   * Visual size of the trigger button. `compact` matches the 7x7 toolbar row on
   * desktop inline; `fab` matches the 30x30 floating drawer in expanded mode.
   */
  size?: "compact" | "fab"
}

type Mode = "list" | "picking"

/**
 * Unified scheduled-messages picker for the composer toolbar. Mirrors the
 * StashedDraftsPicker shape: single trigger button
 * with a presence dot when there are pending sends, popover with an action
 * in the header and a list below.
 *
 * Two modes share the popover:
 *   - **list**: pending rows for this stream + a "Schedule send" button in
 *     the header. Clicking a row links to the full /scheduled page; the row
 *     trash icon cancels.
 *   - **picking**: preset chips + custom datetime input. Picking a time
 *     calls `onSchedule(when)` and closes the popover. Back returns to list.
 *
 * Folding both into one button avoids the "two scheduling icons in the
 * composer" smell — the action and the inventory live behind a single
 * affordance.
 */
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
  // Lifted out of the row so the drawer stacks above the popover. Local
  // state inside `ScheduledRow` only worked when the popover stayed open,
  // which produced an obvious z-index fight (popover painting over the
  // bottom sheet). We instead close the popover when long-press fires and
  // render the drawer at the picker's top level, outside the popover tree.
  const [actionTarget, setActionTarget] = useState<ScheduledMessageView | null>(null)
  const { setTriggerRef, anchor } = useComposerAnchor(open)

  const { items } = useScheduledList(workspaceId, "pending", streamId)
  const cancelMutation = useCancelScheduled(workspaceId)
  const sendNowMutation = useSendScheduledNow(workspaceId)
  // Virtual-keyboard guard keys off the ACTIVE input — a soft keyboard is only
  // up when the user is actually typing with a finger.
  const isTouchInput = useInputMode() === "touch"
  const actionSide = useComposerActionSide()
  // Browser-local timezone is the default everywhere in the UI — native
  // pickers operate in device-local, so we keep the custom-time path on
  // device-local to avoid silent drift. The user's saved profile timezone
  // (`prefTimezone`) is offered as an *opt-in alternative* on the calendar
  // preset rows ("Tomorrow 9am"): when the two timezones resolve a preset
  // to different instants, the row becomes a split button so the user can
  // pick either "9am in my current location" or "9am in my home timezone".
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone
  // Pull from `UserPreferences.timezone` (always set, defaults to "UTC") via
  // the preferences context — `User.timezone` is `string | null` on the
  // domain model and frequently null on accounts that haven't completed the
  // setup wizard, which silently disabled the alt-tz split for those users.
  const prefTimezone = usePreferencesOptional()?.preferences?.timezone ?? null
  // Calendar presets ("Tomorrow morning", "Next week") resolve against the
  // viewer's working schedule — start of work replaces 9am, working-week start
  // replaces Monday.
  const workSchedule = useEffectiveWorkSchedule(workspaceId)

  const count = items.length
  // The phone foot hides this trigger and shows presence on its "+" instead,
  // so the count has to travel up to the composer.
  useReportScheduledCount(count)
  // Re-anchor relative-time labels each time the popover opens.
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
  // A handed-off schedule may open the composer's question; Enter there answers it,
  // so focus returns to the composer instead of this trigger.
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
    // Block opens while controls are disabled (sending in flight), but
    // always honor closes — otherwise Escape / outside-click can't dismiss
    // the popover if disable flips on while it's open.
    if (controlsDisabled && next) return
    setOpen(next)
    if (!next) resetToList()
  }

  const enterPickingMode = () => {
    setMode("picking")
    setShowCustom(false)
    setShowDuration(false)
  }

  // A picked time is the END of the schedule flow — only then does the
  // popover close. The "Schedule send" mode switch and the picking UI itself
  // never close: the flow stays open until a time is actually chosen.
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
    // Default to device-local; pref-tz is opt-in via the split-button dropdown.
    finishSchedule(computeRemindAt(preset, new Date(), overrideTz ?? timezone, workSchedule))
  }

  const handleDurationSubmit = (when: Date) => {
    finishSchedule(when)
  }

  const handleCustomSubmit = () => {
    const when = parseLocalDateTime(customDate, customTime)
    if (!when) return
    // Clamp 30s into the future so the server's 5s clamp doesn't surprise a
    // user picking "now-ish" as a way of saying "send shortly".
    const minMs = Date.now() + 30_000
    finishSchedule(when.getTime() < minMs ? new Date(minMs) : when)
  }

  const previewLabel = useMemo(() => {
    const d = parseLocalDateTime(customDate, customTime)
    if (!d) return null
    return formatFutureTime(d, new Date(), { timezone })
  }, [customDate, customTime, timezone])

  const handleEdit = (scheduled: ScheduledMessageView) => {
    // Close the popover first, then defer mounting the dialog to the next
    // tick. Same pointerdown that triggered the row click would otherwise
    // bubble to vaul's outside-click detection on the brand-new drawer
    // overlay and dismiss it immediately. Same defer pattern is used by
    // the action drawer below.
    setOpen(false)
    setTimeout(() => setEditing(scheduled), 0)
  }

  const handleRequestActions = (scheduled: ScheduledMessageView) => {
    // Long-press on a row routes here. Close the popover first so its
    // backdrop doesn't paint over the bottom sheet, then surface the drawer
    // (rendered at the top level below, outside the popover tree).
    setOpen(false)
    setTimeout(() => setActionTarget(scheduled), 0)
  }

  return (
    <>
      <Popover open={open} onOpenChange={handleOpenChange}>
        {/* Anchor above the whole composer (not the trigger) so the popover
            doesn't paint over the editor — null in the expanded FAB layout,
            where the trigger anchors normally. */}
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
                // Built fresh each time — the composer is mounted for the
                // lifetime of a session, so a memoized seed would go stale.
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
            // Close the action drawer first, defer the edit-dialog mount to
            // the next tick — same reason as `handleEdit` above (vaul outside-
            // click detection vs. the click that triggered this transition).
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
  // Disable Schedule until both halves are filled — `parseLocalDateTime`
  // returns null on either-empty, which would otherwise let the click fire
  // and silently no-op.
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
          {/* Use the canonical DateTimeField (split native date + time inputs)
              rather than a single `<input type="datetime-local">` — Android only
              opens its picker via the trailing calendar icon on the combo input,
              which made the time half effectively un-editable on phones. */}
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

/**
 * Single row in the preset list. Renders as a plain button by default; when
 * the user has a saved profile timezone that resolves a *calendar* preset
 * ("Tomorrow 9am", "Next Monday 9am") to a different instant than the
 * device-local timezone does, we render a split button instead — main click
 * still fires in device-local (the established default), the chevron opens
 * a side-menu listing both resolved times so the user can opt into "9am in
 * my home timezone" without having to do offset math.
 *
 * Visual matches the `GroupedItem` split-button in `message-context-menu`
 * (the "Copy as Markdown ↘ Plain text" pattern): each half owns its own
 * hover/focus background, separated by a `border-l`; the chevron's menu
 * opens to the right like a Radix submenu rather than below the row.
 *
 * Duration presets ("In 15 minutes") are timezone-invariant, so the split
 * never appears for them.
 */
function PresetRow({ preset, timezone, prefTimezone, workSchedule, onPreset }: PresetRowProps) {
  const now = useMemo(() => new Date(), [])
  const localDate = useMemo(
    () => computeRemindAt(preset, now, timezone, workSchedule),
    [preset, now, timezone, workSchedule]
  )
  // Calendar presets only — duration presets resolve to the same instant in
  // every timezone.
  const prefDate = useMemo(() => {
    if (preset.kind !== "calendar") return null
    if (!prefTimezone || prefTimezone === timezone) return null
    return computeRemindAt(preset, now, prefTimezone, workSchedule)
  }, [preset, now, timezone, prefTimezone, workSchedule])
  // Even with different tz strings the offsets can match at the resolved
  // wall-clock (e.g. London ↔ Lisbon at certain times of year). Don't show
  // the split when both options would fire at the same moment.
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
  /**
   * Mobile long-press handler — the picker hosts the action drawer at its
   * top level (above the popover) so we just bubble the request up; the
   * picker closes the popover and opens the drawer in one shot. Keeping
   * the drawer state out of the row is what fixes the popover-paints-over-
   * drawer z-index fight.
   */
  onRequestActions: (scheduled: ScheduledMessageView) => void
}

/**
 * Row inside the composer popover. Mirrors the `/scheduled` list-row:
 *   - Body click opens the edit dialog.
 *   - The Send-now / Edit / Cancel triplet (shared `ScheduledActions` cluster)
 *     hover/focus-reveals for a mouse and is hidden for a finger
 *     (`reveal-actions-hover-only`).
 *   - Touch reaches the actions via long-press → bottom-sheet drawer, or via
 *     the edit dialog opened by the body tap.
 */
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
            {label}
            {attachmentCount > 0 && <span className="ml-1.5">· {attachmentCount} 📎</span>}
          </p>
        </button>
        {/* Mouse: hover/focus-reveal the inline triplet. Touch: hidden — a
            finger taps the body (→ edit dialog, which now carries Send now +
            Delete) or long-presses for the action drawer, so the persistent
            icons that used to clutter the popover row are gone on mobile. */}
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
