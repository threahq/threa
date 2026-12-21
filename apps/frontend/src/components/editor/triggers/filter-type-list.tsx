import { forwardRef, useCallback } from "react"
import { STREAM_ICONS } from "@/lib/stream-visuals"
import { SuggestionList, type SuggestionListRef, type SuggestionListProps } from "./suggestion-list"
import type { FilterTypeItem } from "./filter-type-extension"

interface FilterTypeListProps extends Omit<
  SuggestionListProps<FilterTypeItem>,
  "getKey" | "ariaLabel" | "renderItem"
> {}

export const FilterTypeList = forwardRef<SuggestionListRef, FilterTypeListProps>(function FilterTypeList(
  { items, clientRect, command, placement },
  ref
) {
  const renderItem = useCallback((item: FilterTypeItem) => <FilterTypeItemContent item={item} />, [])

  return (
    <SuggestionList
      ref={ref}
      items={items}
      clientRect={clientRect}
      command={command}
      getKey={(item) => item.id}
      ariaLabel="Stream type options"
      width="240px"
      renderItem={renderItem}
      placement={placement}
    />
  )
})

function FilterTypeItemContent({ item }: { item: FilterTypeItem }) {
  const Icon = STREAM_ICONS[item.value]

  return (
    <>
      <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-control bg-muted">
        <Icon className="h-4 w-4 text-muted-foreground" />
      </div>
      <div className="flex flex-1 flex-col items-start min-w-0">
        <span className="font-medium">{item.label}</span>
        <span className="text-xs text-muted-foreground truncate">{item.description}</span>
      </div>
    </>
  )
}
