import { type KeyboardEvent, type ReactElement, type ReactNode, useCallback, useState, useEffect, useRef } from "react"
import { ChevronDown } from "lucide-react"
import type { LucideIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Drawer, DrawerContent, DrawerTitle, DrawerTrigger } from "@/components/ui/drawer"
import { useInputMode } from "@/hooks/use-input-mode"
import { cn } from "@/lib/utils"

interface SearchableSelectProps<T> {
  items: T[]
  value: T | null
  onChange: (item: T) => void
  getKey: (item: T) => string
  getKeywords: (item: T) => string[]
  renderItem: (item: T, isSelected: boolean) => ReactNode
  renderSelected?: (item: T) => ReactNode
  placeholder?: string
  searchPlaceholder?: string
  emptyMessage?: string
  triggerIcon?: LucideIcon
  showAvailableCount?: boolean
  availableLabel?: (n: number) => string
  disabled?: boolean
  className?: string
  contentClassName?: string
  align?: "start" | "center" | "end"
  prefixContent?: (helpers: { close: () => void }) => ReactNode
  "data-testid"?: string
  trigger?: ReactElement
  onCloseAutoFocus?: (event: Event) => void
  "aria-labelledby"?: string
  "aria-describedby"?: string
  id?: string
}

export function SearchableSelect<T>({
  items,
  value,
  onChange,
  getKey,
  getKeywords,
  renderItem,
  renderSelected,
  placeholder = "Select...",
  searchPlaceholder = "Search...",
  emptyMessage = "No results found.",
  triggerIcon: TriggerIcon,
  showAvailableCount = false,
  availableLabel = (n) => `${n} available`,
  disabled = false,
  className,
  contentClassName,
  align = "start",
  prefixContent,
  "data-testid": testId,
  trigger,
  onCloseAutoFocus,
  "aria-labelledby": ariaLabelledBy,
  "aria-describedby": ariaDescribedBy,
  id,
}: SearchableSelectProps<T>) {
  const isTouch = useInputMode() === "touch"
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState("")
  const [listboxId, setListboxId] = useState<string | undefined>()
  const listboxRef = useCallback((node: HTMLDivElement | null) => setListboxId(node?.id || undefined), [])
  const popoverSearchRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!open) setSearch("")
  }, [open])

  useEffect(() => {
    if (open) popoverSearchRef.current?.focus()
  }, [open])

  const handleSelect = (item: T) => {
    onChange(item)
    setOpen(false)
  }

  const openOnArrowKey = (event: KeyboardEvent) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return
    event.preventDefault()
    setOpen(true)
  }

  const triggerContent = value ? (
    <span className="flex items-center gap-2 min-w-0 flex-1 truncate">
      {TriggerIcon && <TriggerIcon className="h-4 w-4 shrink-0 text-muted-foreground" />}
      <span className="truncate">{(renderSelected ?? ((v: T) => renderItem(v, true)))(value)}</span>
    </span>
  ) : (
    <span className="flex items-center gap-2 min-w-0 flex-1 truncate font-normal text-muted-foreground">
      {TriggerIcon && <TriggerIcon className="h-4 w-4 shrink-0" />}
      <span className="truncate">{placeholder}</span>
      {showAvailableCount && items.length > 0 && (
        <span className="ml-auto pl-2 text-xs text-muted-foreground shrink-0 tabular-nums">
          {availableLabel(items.length)}
        </span>
      )}
    </span>
  )

  const triggerButton = trigger ?? (
    <Button
      id={id}
      type="button"
      variant="outline"
      role="combobox"
      aria-expanded={open}
      aria-haspopup="listbox"
      aria-controls={open ? listboxId : undefined}
      aria-labelledby={ariaLabelledBy}
      aria-describedby={ariaDescribedBy}
      disabled={disabled}
      data-testid={testId}
      className={cn("w-full justify-between gap-2 px-3 font-normal", className)}
    >
      {triggerContent}
      <ChevronDown
        className={cn("h-4 w-4 shrink-0 opacity-50 transition-transform duration-150", open && "rotate-180 opacity-80")}
      />
    </Button>
  )

  const commandList = (
    <>
      <CommandEmpty>{emptyMessage}</CommandEmpty>
      {prefixContent && <CommandGroup>{prefixContent({ close: () => setOpen(false) })}</CommandGroup>}
      <CommandGroup>
        {items.map((item) => {
          const key = getKey(item)
          const isSelected = value !== null && getKey(value) === key
          return (
            <CommandItem key={key} value={key} keywords={getKeywords(item)} onSelect={() => handleSelect(item)}>
              {renderItem(item, isSelected)}
            </CommandItem>
          )
        })}
      </CommandGroup>
    </>
  )

  if (isTouch) {
    return (
      <Drawer open={open} onOpenChange={setOpen}>
        <DrawerTrigger asChild onKeyDown={openOnArrowKey}>
          {triggerButton}
        </DrawerTrigger>
        <DrawerContent
          className={cn("pb-[env(safe-area-inset-bottom)]", contentClassName)}
          onCloseAutoFocus={onCloseAutoFocus}
        >
          <DrawerTitle className="sr-only">{searchPlaceholder}</DrawerTitle>
          <Command>
            <CommandInput placeholder={searchPlaceholder} value={search} onValueChange={setSearch} />
            <CommandList ref={listboxRef} className="max-h-[70dvh] overscroll-contain">
              {commandList}
            </CommandList>
          </Command>
        </DrawerContent>
      </Drawer>
    )
  }

  return (
    <Popover open={open} onOpenChange={setOpen} modal={false}>
      <PopoverTrigger asChild onKeyDown={openOnArrowKey}>
        {triggerButton}
      </PopoverTrigger>
      <PopoverContent
        className={cn("w-[--radix-popover-trigger-width] max-w-[calc(100vw-1rem)] p-0", contentClassName)}
        align={align}
        onWheel={(e) => e.stopPropagation()}
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <Command>
          <CommandInput
            ref={popoverSearchRef}
            placeholder={searchPlaceholder}
            value={search}
            onValueChange={setSearch}
          />
          <CommandList ref={listboxRef} className="max-h-[min(60vh,360px)] overscroll-contain">
            {commandList}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}
