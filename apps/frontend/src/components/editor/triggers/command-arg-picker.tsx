import { forwardRef } from "react"
import type { Placement } from "@floating-ui/react"
import { SlidersHorizontal } from "lucide-react"
import type { CommandArgumentSuggestion } from "@threahq/types"
import { SuggestionList, type SuggestionListRef } from "./suggestion-list"

export type CommandArgPickerRef = SuggestionListRef

interface CommandArgPickerProps {
  items: CommandArgumentSuggestion[]
  clientRect: (() => DOMRect | null) | null
  command: (item: CommandArgumentSuggestion) => void
  placement?: Placement
  deferSelection?: boolean
  query: string
}

function CommandArgContent({ item }: { item: CommandArgumentSuggestion }) {
  const primary = item.label ?? item.value
  const secondary = item.description ?? (item.label ? item.value : undefined)
  return (
    <>
      <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-primary/15 text-primary">
        <SlidersHorizontal className="h-4 w-4" />
      </div>
      <div className="flex flex-1 flex-col items-start min-w-0 overflow-hidden">
        <span className="text-[13px] font-medium truncate w-full">{primary}</span>
        {secondary ? <span className="text-xs text-muted-foreground truncate w-full">{secondary}</span> : null}
      </div>
    </>
  )
}

export const CommandArgPicker = forwardRef<CommandArgPickerRef, CommandArgPickerProps>(function CommandArgPicker(
  { items, clientRect, command, placement, deferSelection, query },
  ref
) {
  return (
    <SuggestionList
      ref={ref}
      items={items}
      clientRect={clientRect}
      command={command}
      getKey={(item) => item.value}
      ariaLabel="Command option suggestions"
      width="w-[300px]"
      renderItem={(item) => <CommandArgContent item={item} />}
      placement={placement}
      deferSelection={deferSelection}
      highlightResetKey={query}
    />
  )
})
