import {
  forwardRef,
  useEffect,
  useId,
  useLayoutEffect,
  useState,
  type ComponentPropsWithoutRef,
  type FocusEvent,
  type PointerEvent,
  type ReactNode,
} from "react"
import { Link } from "react-router-dom"
import {
  Check,
  ChevronDown,
  ChevronRight,
  Info,
  Keyboard,
  Loader2,
  Lock,
  Monitor,
  MonitorSmartphone,
  Plus,
  Smartphone,
  TriangleAlert,
  User,
  X,
  type LucideIcon,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { RadioGroup, RadioGroupItem, UnstyledRadioGroup, UnstyledRadioGroupItem } from "@/components/ui/radio-group"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Skeleton } from "@/components/ui/skeleton"
import { Switch } from "@/components/ui/switch"
import { cn } from "@/lib/utils"
import { useOptionalSettings } from "@/contexts/settings-context"
import { useIsMobile } from "@/hooks/use-mobile"
import { useCoarsePointer } from "@/hooks/use-pointer"
import { useScrollEdges, type ScrollEdges } from "@/hooks/use-scroll-edges"
import {
  sectionTitle,
  settingAnchorId,
  settingDef,
  settingsSectionHeadingId,
  upperFirst,
  type AnySettingId,
  type SettingAppliesOn,
  type SettingsSectionId,
  type StreamSettingsSectionId,
} from "./settings-registry"
import { useCommittedInteger, type CommittedInteger, type SaveState } from "./committed-field"
import { SettingChangedMark, SettingTwinLink } from "./setting-relations"
import { SETTING_MUTED_NOTE_TEXT, SETTING_NOTE_TEXT, SETTING_SECTION_HEADING_TEXT } from "./setting-text"

export function settingIds(anchor: string) {
  const base = settingAnchorId(anchor)
  return {
    row: base,
    label: `${base}-label`,
    description: `${base}-description`,
    control: `${base}-control`,
    reason: `${base}-reason`,
    notice: `${base}-notice`,
    scope: `${base}-scope`,
    error: `${base}-error`,
  }
}

export const SETTING_CONTROL_WIDTH = "w-full sm:w-72"

export const SETTING_CONTROL_HEIGHT = "h-11 sm:h-9 [@media(pointer:coarse)]:min-h-11"

export const SETTING_ITEM_DIVIDERS = "divide-y divide-border/50"

const SCROLL_EDGE = "pointer-events-none absolute inset-x-0 h-3 border-border/50 transition-opacity duration-150"

export function SettingPeopleList({ className, ...props }: ComponentPropsWithoutRef<"ul">) {
  const [list, setList] = useState<HTMLUListElement | null>(null)
  const { above, below } = useScrollEdges(list)
  return (
    <div className="group/people relative -mx-4 overflow-hidden last:!-mb-3 last:rounded-b-[calc(var(--radius)-1px)]">
      <ul
        ref={setList}
        className={cn(
          "max-h-[28rem] overflow-y-auto px-4 scrollbar-thin group-last/people:pb-3",
          SETTING_ITEM_DIVIDERS,
          className
        )}
        {...props}
      />
      <ScrollEdgeShadows above={above} below={below} bottomClassName="group-last/people:border-b-0" />
    </div>
  )
}

export function ScrollEdgeShadows({
  above,
  below,
  bottomClassName,
}: ScrollEdges & {
  bottomClassName?: string
}) {
  return (
    <>
      <div
        aria-hidden
        className={cn(
          SCROLL_EDGE,
          "top-0 border-t bg-gradient-to-b from-foreground/[0.06] to-transparent",
          above ? "opacity-100" : "opacity-0"
        )}
      />
      <div
        aria-hidden
        className={cn(
          SCROLL_EDGE,
          "bottom-0 border-b bg-gradient-to-t from-foreground/[0.06] to-transparent",
          bottomClassName,
          below ? "opacity-100" : "opacity-0"
        )}
      />
    </>
  )
}

export const SETTING_CONTROL_CLASS = `${SETTING_CONTROL_HEIGHT} ${SETTING_CONTROL_WIDTH}`

function IconNoteLine({
  icon: Icon,
  id,
  role,
  className,
  children,
}: {
  icon: LucideIcon
  id?: string
  role?: "alert" | "status"
  className: string
  children: ReactNode
}) {
  return (
    <span id={id} role={role} className={cn("flex items-start gap-1.5", SETTING_NOTE_TEXT, className)}>
      <Icon aria-hidden className="mt-px h-3.5 w-3.5 shrink-0" />
      <span className="min-w-0">{children}</span>
    </span>
  )
}

const REASON_TONE = "mt-1 font-medium text-foreground/80"

export function DisabledReason({ id, children }: { id?: string; children: ReactNode }) {
  return (
    <IconNoteLine icon={Lock} id={id} className={REASON_TONE}>
      {children}
    </IconNoteLine>
  )
}

export const INACTIVE_CONTROL_CLASS = "aria-disabled:cursor-not-allowed aria-disabled:opacity-50"

export interface SettingUnavailable {
  reason: string
  value: string
}

function notSetUpOnServer(feature: string): SettingUnavailable {
  return {
    reason: `${feature} isn't set up on this Threa server. Whoever runs the server can set it up.`,
    value: "Not set up on this server",
  }
}

export const NOT_SET_UP_ON_SERVER = {
  analytics: notSetUpOnServer("Usage reporting"),
  push: notSetUpOnServer("Push"),
  github: notSetUpOnServer("The GitHub app"),
  linear: notSetUpOnServer("Linear"),
} as const

export function SettingNotice({
  id,
  icon = Info,
  role,
  children,
}: {
  id?: string
  icon?: LucideIcon
  role?: "status"
  children: ReactNode
}) {
  return (
    <IconNoteLine icon={icon} id={id} role={role} className={REASON_TONE}>
      {children}
    </IconNoteLine>
  )
}

export function SettingControlSkeleton({ className }: { className?: string }) {
  return <Skeleton aria-hidden data-slot="setting-control-skeleton" className={cn(SETTING_CONTROL_HEIGHT, className)} />
}

export const SettingAddButton = forwardRef<HTMLButtonElement, ComponentPropsWithoutRef<typeof Button>>(
  function SettingAddButton({ children, className, ...props }, ref) {
    return (
      <Button
        ref={ref}
        type="button"
        variant="outline"
        size="sm"
        className={cn(SETTING_CONTROL_HEIGHT, className)}
        {...props}
      >
        <Plus className="mr-1 h-3.5 w-3.5" aria-hidden />
        {children}
      </Button>
    )
  }
)

export function SettingEmptyNote({ children }: { children: ReactNode }) {
  return <p className={SETTING_MUTED_NOTE_TEXT}>{children}</p>
}

const SETTING_VALUE_INSET = "sm:pl-[calc(0.75rem+1px)]"

function useClipped(element: HTMLElement | null, text: ReactNode): boolean {
  const [clipped, setClipped] = useState(false)
  useLayoutEffect(() => {
    if (!element) return
    const measure = () => setClipped(element.scrollWidth > element.clientWidth + 1)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [element, text])
  return clipped
}

export function SettingValue({
  id,
  placeholder = "Not set",
  className,
  children,
}: {
  id?: string
  placeholder?: string
  className?: string
  children?: ReactNode
}) {
  const empty = children === null || children === undefined || children === "" || children === false
  const [text, setText] = useState<HTMLSpanElement | null>(null)
  const clipped = useClipped(text, children)
  const [whole, setWhole] = useState(false)
  const frame = cn(
    "block min-w-0 text-left text-sm",
    SETTING_VALUE_INSET,
    empty ? "text-muted-foreground" : "text-foreground",
    className
  )
  const content = (
    <span ref={setText} className={cn("block", whole ? "whitespace-normal break-words" : "truncate")}>
      {empty ? placeholder : children}
    </span>
  )
  if (!clipped && !whole) {
    return (
      <div id={id} data-setting-value="" className={frame}>
        {content}
      </div>
    )
  }
  return (
    <button
      id={id}
      type="button"
      data-setting-value=""
      aria-expanded={whole}
      onClick={() => setWhole((shown) => !shown)}
      className={cn(
        frame,
        "rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [@media(pointer:coarse)]:min-h-11"
      )}
    >
      {content}
    </button>
  )
}

export function SettingActions({ children }: { children: ReactNode }) {
  return <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center sm:[&>*]:grow">{children}</div>
}

export const SettingRemoveButton = forwardRef<
  HTMLButtonElement,
  Omit<ComponentPropsWithoutRef<typeof Button>, "children" | "aria-label"> & { label: string }
>(function SettingRemoveButton({ label, className, ...props }, ref) {
  return (
    <Button
      ref={ref}
      type="button"
      variant="ghost"
      size="icon"
      aria-label={label}
      className={cn(
        "size-11 shrink-0 text-muted-foreground hover:text-foreground sm:size-9 [@media(pointer:coarse)]:size-11",
        className
      )}
      {...props}
    >
      <X aria-hidden />
    </Button>
  )
})

type StateActionButton = Omit<ComponentPropsWithoutRef<typeof Button>, "variant" | "size" | "asChild"> & {
  children: ReactNode
}

type StateActionLink = {
  href: string
  reloadDocument?: boolean
  className?: string
  "aria-describedby"?: string
  children: ReactNode
}

export function SettingStateAction({
  id,
  children,
  action,
  live = false,
}: {
  id?: string
  children: ReactNode
  action: StateActionButton | StateActionLink
  live?: boolean
}) {
  const generatedId = useId()
  const stateId = id ?? generatedId
  const describedBy = [stateId, action["aria-describedby"]].filter(Boolean).join(" ")
  const actionClass = cn("w-full shrink-0 sm:w-auto", SETTING_CONTROL_HEIGHT, action.className)
  let control: ReactNode
  if ("href" in action) {
    control = (
      <Button variant="outline" size="sm" className={actionClass} asChild>
        <Link to={action.href} reloadDocument={action.reloadDocument} aria-describedby={describedBy}>
          {action.children}
        </Link>
      </Button>
    )
  } else {
    const { className: _className, "aria-describedby": _describedBy, ...button } = action
    control = (
      <Button
        type="button"
        variant="outline"
        size="sm"
        aria-describedby={describedBy}
        className={actionClass}
        {...button}
      />
    )
  }
  return (
    <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
      <p id={stateId} aria-live={live ? "polite" : undefined} className={SETTING_MUTED_NOTE_TEXT}>
        {children}
      </p>
      {control}
    </div>
  )
}

export function OnlyYouBadge() {
  return <SettingBadge icon={User}>Only you</SettingBadge>
}

export function SettingsSection({
  section,
  children,
  aside,
}: {
  section: SettingsSectionId | StreamSettingsSectionId
  children: ReactNode
  aside?: ReactNode
}) {
  const headingId = settingsSectionHeadingId(section)
  const title = sectionTitle(section)
  return (
    <section aria-labelledby={headingId} className="space-y-2">
      <div className="flex min-h-6 items-end justify-between gap-3">
        <h3
          id={headingId}
          tabIndex={-1}
          className={cn(
            "flex min-h-6 items-center rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring",
            SETTING_SECTION_HEADING_TEXT
          )}
        >
          {title}
        </h3>
        {aside}
      </div>
      <div className="divide-y divide-border rounded-lg border bg-card">{children}</div>
    </section>
  )
}

export function SettingBadge({
  icon: Icon,
  className,
  children,
  ...props
}: Omit<ComponentPropsWithoutRef<"span">, "children"> & { icon?: LucideIcon; children: ReactNode }) {
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-1.5 py-px text-xs font-medium leading-4 text-muted-foreground",
        className
      )}
      {...props}
    >
      {Icon && <Icon className="h-3 w-3" aria-hidden />}
      {children}
    </span>
  )
}

interface ScopeContext {
  touchOnly: boolean
  phoneLayout: boolean
}

function useScopeContext(): ScopeContext {
  return { touchOnly: useCoarsePointer(), phoneLayout: useIsMobile() }
}

function scopeBadgesShown(
  device: boolean | undefined,
  appliesOn: SettingAppliesOn | undefined,
  { touchOnly, phoneLayout }: ScopeContext
) {
  return (
    !!device ||
    appliesOn === "phones" ||
    (appliesOn === "keyboards" && touchOnly) ||
    (appliesOn === "desktop" && phoneLayout)
  )
}

export function SettingScopeBadges({
  device,
  appliesOn,
  id,
}: {
  device?: boolean
  appliesOn?: SettingAppliesOn
  id?: string
}) {
  const context = useScopeContext()
  if (!scopeBadgesShown(device, appliesOn, context)) return null
  return (
    <span id={id} className="inline-flex flex-wrap items-center gap-2">
      {device && <SettingBadge icon={MonitorSmartphone}>This device</SettingBadge>}
      {appliesOn === "phones" && <SettingBadge icon={Smartphone}>Phones</SettingBadge>}
      {appliesOn === "keyboards" && context.touchOnly && <SettingBadge icon={Keyboard}>Keyboards</SettingBadge>}
      {appliesOn === "desktop" && context.phoneLayout && <SettingBadge icon={Monitor}>Desktop layout</SettingBadge>}
    </span>
  )
}

function SettingMarks({ setting }: { setting: AnySettingId }) {
  const def = settingDef(setting)
  return (
    <>
      <SettingChangedMark setting={setting} />
      <SettingScopeBadges device={def.device} appliesOn={def.appliesOn} id={settingIds(setting).scope} />
    </>
  )
}

function SettingRowHeading({
  id,
  htmlFor,
  label,
  marks,
}: {
  id?: string
  htmlFor?: string
  label: ReactNode
  marks?: ReactNode
}) {
  return (
    <span className="flex flex-wrap items-center gap-2">
      {htmlFor ? (
        <Label id={id} htmlFor={htmlFor} className="cursor-pointer leading-snug">
          {label}
        </Label>
      ) : (
        <span id={id} className="text-sm font-medium leading-snug">
          {label}
        </span>
      )}
      {marks}
    </span>
  )
}

export function useSettingDescribedBy(
  setting: AnySettingId,
  {
    description = !!settingDef(setting).description,
    extra = [],
  }: { description?: boolean; extra?: (string | false | null | undefined)[] } = {}
): string | undefined {
  const def = settingDef(setting)
  const ids = settingIds(setting)
  const scoped = scopeBadgesShown(def.device, def.appliesOn, useScopeContext())
  return [description && ids.description, scoped && ids.scope, ...extra].filter(Boolean).join(" ") || undefined
}

export function SettingDependents({ parent, children }: { parent: AnySettingId; children: ReactNode }) {
  return (
    <div
      role="group"
      aria-labelledby={settingIds(parent).label}
      data-dependents-of={parent}
      className="divide-y divide-border"
    >
      {children}
    </div>
  )
}

export const landingTargetProps = {
  tabIndex: -1,
  onPointerDown: (event: PointerEvent<HTMLElement>) => {
    event.currentTarget.dataset.pointerFocus = "true"
  },
  onPointerUp: (event: PointerEvent<HTMLElement>) => {
    delete event.currentTarget.dataset.pointerFocus
  },
  onFocus: (event: FocusEvent<HTMLElement>) => {
    const row = event.currentTarget
    if (event.target !== row || row.dataset.pointerFocus) return
    row.dataset.landed = "true"
  },
  onBlur: (event: FocusEvent<HTMLElement>) => {
    if (event.target === event.currentTarget) delete event.currentTarget.dataset.landed
  },
} as const

export const LANDING_TARGET_CLASS =
  "scroll-mt-6 outline-none transition-colors duration-700 data-[highlighted=true]:bg-primary/10 data-[landed=true]:ring-2 data-[landed=true]:ring-inset data-[landed=true]:ring-ring motion-reduce:transition-none"

interface SettingRowLayoutProps {
  control?: ReactNode
  children?: ReactNode
  stacked?: boolean
  labelFor?: boolean
  toggle?: boolean
  inactive?: ReactNode
  notice?: ReactNode
  noticeIcon?: LucideIcon
}

type SettingRowProps = SettingRowLayoutProps &
  (
    | {
        setting: AnySettingId
        description?: ReactNode
      }
    | {
        label: ReactNode
        description?: ReactNode
        anchor?: string
        landing?: boolean
        marks?: ReactNode
      }
  )

export function SettingRow(props: SettingRowProps) {
  const { control, children, stacked = false, description, toggle = false, inactive, notice, noticeIcon } = props
  const generatedAnchor = useId()
  const setting = "setting" in props ? props.setting : null
  const anchor = "anchor" in props ? props.anchor : undefined
  const def = setting ? settingDef(setting) : null
  const ids = settingIds(setting ?? anchor ?? generatedAnchor)
  const label = def ? def.label : (props as { label: ReactNode }).label
  const labelFor = props.labelFor ?? (setting !== null || anchor !== undefined)
  const shownDescription = description ?? def?.description
  const landingAnchor = setting ?? ("landing" in props && props.landing ? anchor : undefined)
  const marks = setting ? <SettingMarks setting={setting} /> : "marks" in props && props.marks
  const descriptionText = (
    <>
      {shownDescription && (
        <span id={ids.description} className={cn("block text-muted-foreground", SETTING_NOTE_TEXT)}>
          {shownDescription}
        </span>
      )}
      {inactive && <DisabledReason id={ids.reason}>{inactive}</DisabledReason>}
      {notice && (
        <SettingNotice id={ids.notice} icon={noticeIcon}>
          {notice}
        </SettingNotice>
      )}
      {setting && <SettingTwinLink setting={setting} />}
    </>
  )

  let text: ReactNode
  if (toggle) {
    text = (
      <Label
        htmlFor={ids.control}
        className="flex min-h-11 min-w-0 flex-1 cursor-pointer flex-col justify-center gap-1 font-normal sm:min-h-0 [@media(pointer:coarse)]:min-h-11"
      >
        <SettingRowHeading id={ids.label} label={label} marks={marks} />
        {descriptionText}
      </Label>
    )
  } else {
    text = (
      <div className="min-w-0 flex-1 space-y-1">
        <SettingRowHeading id={ids.label} htmlFor={labelFor ? ids.control : undefined} label={label} marks={marks} />
        {descriptionText}
      </div>
    )
  }

  let layout = "flex-col sm:flex-row sm:items-center sm:justify-between"
  if (stacked) layout = "flex-col"
  else if (toggle) layout = "flex-row items-center justify-between"

  const rowProps = landingAnchor
    ? {
        id: ids.row,
        "data-setting": landingAnchor,
        ...landingTargetProps,
        className: cn("px-4 py-3 first:rounded-t-lg last:rounded-b-lg", LANDING_TARGET_CLASS),
      }
    : { className: "px-4 py-3 first:rounded-t-lg last:rounded-b-lg" }

  return (
    <div {...rowProps}>
      <div className={cn("flex gap-x-4 gap-y-3", layout)}>
        {text}
        {control && (
          <div
            data-setting-control={toggle || stacked ? undefined : ""}
            className={cn(
              "shrink-0",
              stacked && "w-full",
              !toggle && !stacked && cn(SETTING_CONTROL_WIDTH, "flex flex-col sm:items-end")
            )}
          >
            {control}
          </div>
        )}
      </div>
      {children && <div className="mt-3">{children}</div>}
    </div>
  )
}

type SettingLinkRowProps = {
  href: string | null
  value?: ReactNode
  preview?: ReactNode
  compact?: boolean
} & (
  | {
      setting: AnySettingId
      description?: ReactNode
    }
  | {
      label: ReactNode
      description?: ReactNode
    }
)

export const SETTING_ROW_CHEVRON_CLASS = "mr-3 h-4 w-4 shrink-0 text-muted-foreground"

export function SettingValueRowBody({
  text,
  value,
  chevron,
  compact = false,
}: {
  text: ReactNode
  value?: ReactNode
  chevron: ReactNode
  compact?: boolean
}) {
  if (value === undefined) {
    return (
      <>
        <span className="min-w-0 flex-1">{text}</span>
        {chevron}
      </>
    )
  }
  return (
    <span className={cn("flex min-w-0 flex-1 flex-col gap-x-4 gap-y-0.5", !compact && "sm:flex-row sm:items-center")}>
      <span className="min-w-0 flex-1">{text}</span>
      <span
        data-setting-control={compact ? undefined : ""}
        className={cn("flex shrink-0 items-center gap-3", compact ? "w-full" : SETTING_CONTROL_WIDTH)}
      >
        <span
          data-setting-value=""
          className={cn("min-w-0 flex-1 truncate text-sm text-foreground", !compact && SETTING_VALUE_INSET)}
        >
          {value}
        </span>
        {chevron}
      </span>
    </span>
  )
}

export function SettingLinkRow(props: SettingLinkRowProps) {
  const { href, value, preview, compact = false } = props
  const setting = "setting" in props ? props.setting : null
  const def = setting ? settingDef(setting) : null
  const label = "label" in props ? props.label : def?.label
  const description = props.description ?? def?.description

  const body = (
    <SettingValueRowBody
      compact={compact}
      value={value}
      text={
        <>
          <SettingRowHeading label={label} marks={setting && <SettingMarks setting={setting} />} />
          {description && (
            <span className={cn("mt-0.5 block text-muted-foreground", SETTING_NOTE_TEXT)}>{description}</span>
          )}
          {preview && <span className="mt-0.5 block min-w-0 truncate text-sm text-foreground">{preview}</span>}
        </>
      }
      chevron={
        href ? (
          <ChevronRight className={SETTING_ROW_CHEVRON_CLASS} aria-hidden />
        ) : (
          <span className={SETTING_ROW_CHEVRON_CLASS} aria-hidden />
        )
      }
    />
  )
  const layout = cn(
    "flex min-h-11 w-full items-center gap-3 text-left",
    compact ? "rounded-md px-2 py-1.5" : "rounded-[inherit] px-4 py-3"
  )
  const row = href ? (
    <Link
      to={href}
      className={cn(
        layout,
        "transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring motion-reduce:transition-none"
      )}
    >
      {body}
    </Link>
  ) : (
    <div className={layout}>{body}</div>
  )
  if (!setting) return row
  return (
    <div
      id={settingIds(setting).row}
      data-setting={setting}
      {...landingTargetProps}
      className={cn("first:rounded-t-lg last:rounded-b-lg", LANDING_TARGET_CLASS)}
    >
      {row}
    </div>
  )
}

export const SETTING_GROUP_BAND_CLASS = "bg-muted/40 px-4 py-1.5 text-xs font-medium text-muted-foreground"

export function SettingGroupBand({ label, children }: { label: ReactNode; children: ReactNode }) {
  const headingId = useId()
  return (
    <div role="group" aria-labelledby={headingId} className="divide-y divide-border [&:first-child>h4]:rounded-t-lg">
      <h4 id={headingId} className={SETTING_GROUP_BAND_CLASS}>
        {label}
      </h4>
      {children}
    </div>
  )
}

export function SegmentedControl<T extends string>({
  options,
  onValueChange,
  className,
  ...props
}: {
  options: readonly ChoiceOption<T>[]
  value: T | ""
  onValueChange: (value: string) => void
  id?: string
  disabled?: boolean
  className?: string
  "aria-labelledby": string
  "aria-describedby"?: string
}) {
  return (
    <UnstyledRadioGroup
      {...props}
      onValueChange={onValueChange}
      orientation="horizontal"
      className={cn("flex flex-wrap gap-0.5 rounded-lg bg-muted p-0.5", className)}
    >
      {options.map((option) => (
        <UnstyledRadioGroupItem
          key={option.value}
          value={option.value}
          className="min-h-11 flex-1 basis-auto whitespace-nowrap rounded-md border border-transparent px-2 text-sm font-medium text-foreground/70 transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 data-[state=checked]:border-foreground/40 data-[state=checked]:bg-background data-[state=checked]:text-foreground data-[state=checked]:shadow-sm motion-reduce:transition-none sm:min-h-8 sm:px-3 [@media(pointer:coarse)]:min-h-11"
        >
          {option.label}
        </UnstyledRadioGroupItem>
      ))}
    </UnstyledRadioGroup>
  )
}

function ChoiceOptionRow({
  id,
  value,
  label,
  description,
  trailing,
  onPick,
}: {
  id: string
  value: string
  label: string
  description?: string
  trailing?: ReactNode
  onPick?: () => void
}) {
  return (
    <div className="relative grid min-h-11 content-center gap-0.5 rounded-md border border-transparent px-3 py-2.5 transition-colors hover:bg-muted/60 has-[[data-state=checked]]:border-primary/50 has-[[data-state=checked]]:bg-primary/5 has-[button:focus-visible]:ring-2 has-[button:focus-visible]:ring-ring has-[[role=radio]:disabled]:opacity-60 motion-reduce:transition-none">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <label
          htmlFor={id}
          className="flex cursor-pointer items-center gap-3 after:absolute after:inset-0 after:rounded-md has-[:disabled]:cursor-not-allowed"
        >
          <RadioGroupItem
            id={id}
            value={value}
            className="shrink-0 focus-visible:ring-0 focus-visible:ring-offset-0"
            aria-labelledby={`${id}-label`}
            aria-describedby={description ? `${id}-description` : undefined}
          />
          <span id={`${id}-label`} className="text-sm font-medium leading-snug">
            {label}
          </span>
        </label>
        {trailing && (
          <div className="relative z-10" onChange={onPick}>
            {trailing}
          </div>
        )}
      </div>
      {description && (
        <span id={`${id}-description`} className={cn("pl-7 text-muted-foreground", SETTING_NOTE_TEXT)}>
          {description}
        </span>
      )}
    </div>
  )
}

export interface ChoiceOption<T extends string> {
  value: T
  label: string
  description?: string
  trailing?: ReactNode
}

interface ChoiceSettingProps<T extends string> {
  setting: AnySettingId
  value: T
  options: readonly ChoiceOption<T>[]
  onValueChange: (value: T) => void
  variant?: "segmented" | "select" | "list"
  optionDescriptionsInMenu?: boolean
  disabled?: boolean
  loading?: boolean
  description?: ReactNode
  children?: ReactNode
}

export function ChoiceSetting<T extends string>({
  setting,
  value,
  options,
  onValueChange,
  variant = options.some((option) => option.description) ? "list" : "segmented",
  optionDescriptionsInMenu = false,
  disabled,
  loading = false,
  description,
  children,
}: ChoiceSettingProps<T>) {
  const ids = settingIds(setting)
  const inMenu = variant === "select" && optionDescriptionsInMenu
  const chosen =
    variant === "list" || inMenu ? undefined : options.find((option) => option.value === value)?.description
  const baseDescription = description ?? settingDef(setting).description
  const shownDescription =
    chosen && baseDescription ? (
      <>
        {baseDescription}
        <span className="mt-0.5 block">{chosen}</span>
      </>
    ) : (
      (chosen ?? baseDescription)
    )
  const describedBy = useSettingDescribedBy(setting, { description: !!shownDescription })
  const groupProps = {
    id: ids.control,
    value,
    disabled,
    onValueChange: (next: string) => onValueChange(next as T),
    "aria-labelledby": ids.label,
    "aria-describedby": describedBy,
  }

  if (loading) {
    return (
      <SettingRow
        setting={setting}
        labelFor={false}
        description={baseDescription}
        stacked={variant === "list"}
        control={<SettingControlSkeleton className={variant === "list" ? "h-24 w-full" : SETTING_CONTROL_WIDTH} />}
      />
    )
  }

  if (variant === "segmented") {
    return (
      <SettingRow
        setting={setting}
        labelFor={false}
        description={shownDescription}
        control={<SegmentedControl {...groupProps} options={options} />}
      >
        {children}
      </SettingRow>
    )
  }

  if (variant === "select") {
    return (
      <SettingRow
        setting={setting}
        labelFor={false}
        description={shownDescription}
        control={
          <Select value={value} disabled={disabled} onValueChange={groupProps.onValueChange}>
            <SelectTrigger
              id={ids.control}
              aria-labelledby={ids.label}
              aria-describedby={groupProps["aria-describedby"]}
              className={SETTING_CONTROL_CLASS}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {options.map((option) => (
                <SelectItem
                  key={option.value}
                  value={option.value}
                  description={inMenu ? option.description : undefined}
                >
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        }
      >
        {children}
      </SettingRow>
    )
  }

  return (
    <SettingRow setting={setting} labelFor={false} description={description} stacked>
      <RadioGroup {...groupProps} className="gap-1.5">
        {options.map((option) => (
          <ChoiceOptionRow
            key={option.value}
            id={`${ids.control}-${option.value}`}
            value={option.value}
            label={option.label}
            description={option.description}
            trailing={option.trailing}
            onPick={option.value === value ? undefined : () => onValueChange(option.value)}
          />
        ))}
      </RadioGroup>
      {children && <div className="mt-3">{children}</div>}
    </SettingRow>
  )
}

export function SwitchSetting({
  setting,
  checked,
  onCheckedChange,
  disabled,
  inactive,
  loading = false,
  description,
  notice,
  noticeIcon,
  error,
  children,
}: {
  setting: AnySettingId
  checked: boolean
  onCheckedChange: (checked: boolean) => void
  disabled?: boolean
  inactive?: ReactNode
  notice?: ReactNode
  noticeIcon?: LucideIcon
  error?: ReactNode
  loading?: boolean
  description?: ReactNode
  children?: ReactNode
}) {
  const ids = settingIds(setting)
  const describedBy = useSettingDescribedBy(setting, {
    description: description !== undefined || !!settingDef(setting).description,
    extra: [!!inactive && ids.reason, !!notice && ids.notice, !!error && ids.error],
  })
  const body =
    error || children ? (
      <div className="space-y-3">
        {error && <SettingFieldError id={ids.error}>{error}</SettingFieldError>}
        {children}
      </div>
    ) : null
  return (
    <SettingRow
      setting={setting}
      description={description}
      inactive={inactive}
      notice={notice}
      noticeIcon={noticeIcon}
      toggle
      control={
        loading ? (
          <SettingControlSkeleton className="h-6 w-11 rounded-full sm:h-6 [@media(pointer:coarse)]:min-h-0" />
        ) : (
          <Switch
            id={ids.control}
            checked={checked}
            disabled={disabled}
            aria-disabled={inactive ? true : undefined}
            onCheckedChange={inactive ? undefined : onCheckedChange}
            aria-labelledby={ids.label}
            aria-describedby={describedBy}
            className={INACTIVE_CONTROL_CLASS}
          />
        )
      }
    >
      {body}
    </SettingRow>
  )
}

export function SettingFieldError({ id, children }: { id?: string; children: ReactNode }) {
  return (
    <IconNoteLine icon={TriangleAlert} id={id} role="alert" className="text-destructive">
      {children}
    </IconNoteLine>
  )
}

export function FieldAddon({
  side,
  className,
  ...props
}: ComponentPropsWithoutRef<"span"> & { side: "start" | "end" }) {
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center border border-input bg-muted px-3 text-sm text-foreground/70",
        side === "start" ? "rounded-l-md border-r-0" : "rounded-r-md border-l-0",
        className
      )}
      {...props}
    />
  )
}

interface NumberInputProps {
  id: string
  field: CommittedInteger
  min: number
  max?: number
  unit?: string
  compact?: boolean
  disabled?: boolean
  "aria-label"?: string
  "aria-labelledby"?: string
  "aria-describedby"?: string
}

const numberErrorId = (id: string) => `${id}-error`

export function NumberInput({
  id,
  field,
  min,
  max,
  unit,
  compact = false,
  disabled,
  "aria-label": ariaLabel,
  "aria-labelledby": labelledBy,
  "aria-describedby": describedBy,
}: NumberInputProps) {
  const unitId = `${id}-unit`
  const rangeId = `${id}-range`
  return (
    <div className={cn("flex w-fit items-stretch", !compact && "sm:ml-auto")}>
      <Input
        ref={field.fieldRef}
        id={id}
        type="number"
        inputMode="numeric"
        min={min}
        max={max}
        step={1}
        value={field.draft}
        disabled={disabled}
        aria-label={ariaLabel}
        aria-labelledby={labelledBy}
        aria-invalid={field.invalid || undefined}
        aria-describedby={[describedBy, unit && unitId, rangeId, field.invalid && numberErrorId(id)]
          .filter(Boolean)
          .join(" ")}
        onChange={(event) => field.change(event.target.value)}
        onBlur={field.commit}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault()
            field.commit()
          }
        }}
        className={cn("w-24", SETTING_CONTROL_HEIGHT, unit && "rounded-r-none")}
      />
      {unit && (
        <FieldAddon side="end" id={unitId}>
          {unit}
        </FieldAddon>
      )}
      <span id={rangeId} className="sr-only">
        {max === undefined ? `${min} or more.` : `From ${min} to ${max}.`}
      </span>
    </div>
  )
}

export function NumberFieldError({ id, min, max }: { id: string; min: number; max?: number }) {
  return (
    <SettingFieldError id={numberErrorId(id)}>
      {max === undefined ? `Enter a whole number of ${min} or more.` : `Enter a whole number from ${min} to ${max}.`}
    </SettingFieldError>
  )
}

type NumberFieldProps = Omit<NumberInputProps, "field" | "max"> & {
  value: number
  max: number
  onCommit: (value: number) => void
  onDraftChange?: (draft: number | null) => void
}

export function NumberField({ value, onCommit, onDraftChange, ...input }: NumberFieldProps) {
  const field = useCommittedInteger({
    saved: value,
    initial: value,
    min: input.min,
    max: input.max,
    onCommit,
    onDraftChange,
  })
  return (
    <div className="grid gap-1 sm:justify-items-end">
      <NumberInput {...input} field={field} />
      {field.invalid && <NumberFieldError id={input.id} min={input.min} max={input.max} />}
    </div>
  )
}

type NumberSettingFieldProps = Omit<NumberFieldProps, "id" | "aria-label" | "aria-labelledby" | "aria-describedby">

export function NumberSetting({
  setting,
  children,
  ...field
}: NumberSettingFieldProps & {
  setting: AnySettingId
  children?: ReactNode
}) {
  const ids = settingIds(setting)
  const describedBy = useSettingDescribedBy(setting)
  return (
    <SettingRow setting={setting} control={<NumberField {...field} id={ids.control} aria-describedby={describedBy} />}>
      {children}
    </SettingRow>
  )
}

export const FOLD_AT_HEIGHT = "at"

export type FoldChoice = "never" | "always" | typeof FOLD_AT_HEIGHT

const FOLD_CHOICE_LABELS: Record<FoldChoice, string> = { never: "Never", always: "Always", at: "Taller than" }

export function FoldSetting({
  setting,
  atSetting,
  noun,
  always = false,
  choice,
  onChoiceChange,
  children,
  ...height
}: NumberSettingFieldProps & {
  setting: AnySettingId
  atSetting: AnySettingId
  noun: { one: string; many: string }
  always?: boolean
  choice: FoldChoice
  onChoiceChange: (choice: FoldChoice) => void
  children?: ReactNode
}) {
  const descriptions: Record<FoldChoice, string> = {
    never: `Every ${noun.one} opens in full.`,
    always: `Every ${noun.one} starts collapsed.`,
    at: `${upperFirst(noun.many)} over the limit below start collapsed.`,
  }
  const choices: FoldChoice[] = always ? ["never", "always", FOLD_AT_HEIGHT] : ["never", FOLD_AT_HEIGHT]
  const inEffect = choice === FOLD_AT_HEIGHT
  const atIds = settingIds(atSetting)
  const atDescribedBy = useSettingDescribedBy(atSetting, { extra: [!inEffect && atIds.notice] })
  return (
    <>
      <ChoiceSetting<FoldChoice>
        setting={setting}
        variant="segmented"
        value={choice}
        options={choices.map((value) => ({ value, label: FOLD_CHOICE_LABELS[value] }))}
        description={descriptions[choice]}
        onValueChange={onChoiceChange}
      />
      <SettingDependents parent={setting}>
        <SettingRow
          setting={atSetting}
          notice={inEffect ? undefined : `Applies when “${FOLD_CHOICE_LABELS.at}” is chosen.`}
          control={
            <div className={cn(!inEffect && "opacity-60 focus-within:opacity-100")}>
              <NumberField {...height} id={atIds.control} aria-describedby={atDescribedBy} />
            </div>
          }
        />
        {children}
      </SettingDependents>
    </>
  )
}

type SettingsDisclosureProps = {
  summary: ReactNode
  children: ReactNode
  defaultOpen?: boolean
  inactive?: ReactNode
} & (
  | {
      setting: AnySettingId
      label?: string
      description?: ReactNode
      contains?: readonly string[]
    }
  | {
      label: string
      settings: readonly AnySettingId[]
    }
)

export const SettingsDisclosureTrigger = forwardRef<
  HTMLButtonElement,
  {
    heading: ReactNode
    headingId?: string
    marks?: ReactNode
    summary?: ReactNode
    inactive?: ReactNode
    className?: string
  }
>(function SettingsDisclosureTrigger({ heading, headingId, marks, summary, inactive, className }, ref) {
  return (
    <CollapsibleTrigger
      ref={ref}
      aria-disabled={inactive ? true : undefined}
      className={cn(
        "group flex min-h-11 w-full items-center gap-3 rounded-[inherit] px-4 py-3 text-left transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring aria-disabled:cursor-not-allowed aria-disabled:hover:bg-transparent data-[state=open]:rounded-b-none motion-reduce:transition-none",
        className
      )}
    >
      <SettingValueRowBody
        text={
          <span className="block space-y-1">
            <SettingRowHeading id={headingId} label={heading} marks={marks} />
            {inactive && <DisabledReason>{inactive}</DisabledReason>}
          </span>
        }
        value={summary}
        chevron={
          <ChevronDown
            aria-hidden
            className={cn(
              SETTING_ROW_CHEVRON_CLASS,
              "transition-transform group-aria-disabled:opacity-50 group-data-[state=open]:rotate-180 motion-reduce:transition-none"
            )}
          />
        }
      />
    </CollapsibleTrigger>
  )
})

export function SettingsDisclosure(props: SettingsDisclosureProps) {
  const { summary, children, defaultOpen = false, inactive } = props
  const activeSetting = useOptionalSettings()?.activeSetting ?? null
  const targets: readonly string[] = "setting" in props ? [props.setting, ...(props.contains ?? [])] : props.settings
  const targeted = activeSetting !== null && targets.includes(activeSetting)
  const [open, setOpen] = useState(targeted || defaultOpen)
  useEffect(() => {
    if (targeted) setOpen(true)
  }, [targeted, activeSetting])

  const def = "setting" in props ? settingDef(props.setting) : null
  const ids = "setting" in props ? settingIds(props.setting) : null
  const label = props.label ?? def?.label
  const description = "setting" in props ? (props.description ?? def?.description) : undefined

  return (
    <Collapsible
      open={open && !inactive}
      onOpenChange={inactive ? undefined : setOpen}
      id={ids?.row}
      data-setting={"setting" in props ? props.setting : undefined}
      {...(ids ? landingTargetProps : {})}
      className={cn("first:rounded-t-lg last:rounded-b-lg", ids && LANDING_TARGET_CLASS)}
    >
      <SettingsDisclosureTrigger
        heading={label}
        headingId={ids?.label}
        marks={"setting" in props && <SettingMarks setting={props.setting} />}
        summary={summary}
        inactive={inactive}
      />
      <CollapsibleContent className={cn(def ? "space-y-3 px-4 pb-4" : "divide-y divide-border border-t")}>
        {description && (
          <p id={ids?.description} className={SETTING_MUTED_NOTE_TEXT}>
            {description}
          </p>
        )}
        {"setting" in props && <SettingTwinLink setting={props.setting} />}
        {children}
      </CollapsibleContent>
    </Collapsible>
  )
}

export function SaveIndicator({ state }: { state: SaveState }) {
  return (
    <span role="status" className="inline-flex h-4 w-4 shrink-0 items-center justify-center">
      {state.kind === "saving" && (
        <>
          <Loader2 aria-hidden className="h-4 w-4 animate-spin text-muted-foreground motion-reduce:animate-none" />
          <span className="sr-only">Saving</span>
        </>
      )}
      {state.kind === "saved" && (
        <>
          <Check aria-hidden className="h-4 w-4 text-muted-foreground" />
          <span className="sr-only">Saved</span>
        </>
      )}
      {state.kind === "error" && <TriangleAlert aria-hidden className="h-4 w-4 text-destructive" />}
    </span>
  )
}

export function SaveError({ state, id }: { state: SaveState; id?: string }) {
  if (state.kind !== "error") return null
  return <SettingFieldError id={id}>{state.message}</SettingFieldError>
}
