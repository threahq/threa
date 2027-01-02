import { useRef, useState, type ComponentProps, type KeyboardEvent, type ReactNode } from "react"
import { EditIcon } from "@/components/icons"
import { cn } from "@/lib/utils"

interface InlineEditProps extends Omit<ComponentProps<"div">, "children"> {
  value: string
  editing: boolean
  onEditingChange: (editing: boolean) => void
  onCommit: (value: string) => void | Promise<void>
  onEnter?: () => void
  label: string
  placeholder?: string
  maxLength?: number
  canEdit?: boolean
  wrap?: boolean
  suffix?: ReactNode
  children: ReactNode
}

const box = "-ml-2 inline-flex min-w-0 items-baseline gap-1 rounded-control px-2 py-1 transition-colors"

export function InlineEdit({
  value,
  editing,
  onEditingChange,
  onCommit,
  onEnter,
  label,
  placeholder,
  maxLength,
  canEdit = true,
  wrap = false,
  suffix,
  children,
  className,
  onClick,
  ...rest
}: InlineEditProps) {
  if (editing) {
    return (
      <InlineEditField
        value={value}
        label={label}
        placeholder={placeholder}
        maxLength={maxLength}
        wrap={wrap}
        suffix={suffix}
        className={className}
        onCommit={onCommit}
        onEnter={onEnter}
        onDone={() => onEditingChange(false)}
      />
    )
  }

  return (
    <div
      {...rest}
      className={cn(
        box,
        "reveal-host",
        canEdit
          ? "cursor-pointer hover:bg-accent/50 hover:ring-1 hover:ring-inset hover:ring-border"
          : "cursor-default",
        className
      )}
      onClick={(event) => {
        onClick?.(event)
        if (canEdit && !event.defaultPrevented) onEditingChange(true)
      }}
    >
      {children}
      {suffix}
      {canEdit && (
        <button
          type="button"
          aria-label={`Edit ${label.toLowerCase()}`}
          className="reveal-actions flex h-[1lh] shrink-0 items-center self-start rounded-inline focus-visible:outline-hidden focus-visible:ring-1 focus-visible:ring-ring"
        >
          <EditIcon className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      )}
    </div>
  )
}

interface InlineEditFieldProps {
  value: string
  label: string
  placeholder?: string
  maxLength?: number
  wrap: boolean
  suffix?: ReactNode
  className?: string
  onCommit: (value: string) => void | Promise<void>
  onEnter?: () => void
  onDone: () => void
}

function InlineEditField({
  value,
  label,
  placeholder,
  maxLength,
  wrap,
  suffix,
  className,
  onCommit,
  onEnter,
  onDone,
}: InlineEditFieldProps) {
  const [draft, setDraft] = useState(value)
  const [saving, setSaving] = useState(false)
  const discardRef = useRef(false)

  const finish = async () => {
    if (saving) return
    const next = draft.trim()
    if (discardRef.current || !next || next === value) {
      onDone()
      return
    }
    setSaving(true)
    try {
      await onCommit(next)
    } catch {
      setSaving(false)
      return
    }
    onDone()
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    if (saving || event.nativeEvent.isComposing) return
    if (event.key === "Enter") {
      event.preventDefault()
      event.currentTarget.blur()
      onEnter?.()
    } else if (event.key === "Escape") {
      event.preventDefault()
      event.stopPropagation()
      discardRef.current = true
      event.currentTarget.blur()
    }
  }

  const Field = wrap ? "textarea" : "input"

  return (
    <div className={cn(box, "bg-background ring-1 ring-inset ring-ring", className)}>
      <span className="inline-grid min-w-0 grid-cols-[minmax(0,max-content)]">
        <span
          aria-hidden="true"
          className={cn(
            "invisible col-start-1 row-start-1 overflow-hidden",
            wrap ? "whitespace-pre-wrap break-words" : "whitespace-pre"
          )}
        >
          {draft || placeholder}
        </span>
        <Field
          aria-label={label}
          value={draft}
          placeholder={placeholder}
          maxLength={maxLength}
          readOnly={saving}
          {...(wrap ? { rows: 1, enterKeyHint: "done" } : { size: 1 })}
          autoFocus
          onFocus={(event) => event.currentTarget.select()}
          onChange={(event) => setDraft(event.target.value.replace(/\s*\n\s*/g, " "))}
          onBlur={() => void finish()}
          onKeyDown={handleKeyDown}
          style={{ font: "inherit", letterSpacing: "inherit" }}
          className="col-start-1 row-start-1 h-full w-full min-w-0 resize-none overflow-hidden border-0 bg-transparent p-0 outline-hidden placeholder:text-muted-foreground"
        />
      </span>
      {suffix}
      <span aria-hidden="true" className="flex h-[1lh] shrink-0 items-center self-start">
        <EditIcon className="h-3.5 w-3.5" />
      </span>
    </div>
  )
}
